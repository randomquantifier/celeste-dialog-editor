use super::registry::{OutlinePin, PresetId};
use crate::filesystem;
use crate::fontgen::{inspect_faces, MAX_OUTLINE_BYTES};
use bytes::Bytes;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    future::Future,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};
use tempfile::NamedTempFile;
use tokio::{runtime::Handle, sync::watch};

const PART_PREFIX: &str = ".outline-download-";
const PART_SUFFIX: &str = ".part";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum DownloadStatus {
    Checking,
    Downloading { received: usize, total: usize },
    Verifying,
    Cancelling,
    Cancelled,
    Ready,
    Failed { message: String },
}

impl DownloadStatus {
    fn active(&self) -> bool {
        matches!(
            self,
            Self::Checking | Self::Downloading { .. } | Self::Verifying | Self::Cancelling
        )
    }
}

struct Job {
    status: Mutex<DownloadStatus>,
    cancel: watch::Sender<bool>,
}

impl Job {
    fn new() -> Self {
        Self {
            status: Mutex::new(DownloadStatus::Checking),
            cancel: watch::channel(false).0,
        }
    }

    fn update(&self, status: DownloadStatus) -> Result<(), String> {
        let mut current = self.status.lock().unwrap();
        if *self.cancel.borrow() {
            return Err("Download cancelled.".into());
        }
        *current = status;
        Ok(())
    }

    fn fail(&self, message: String) {
        let mut status = self.status.lock().unwrap();
        *status = if *self.cancel.borrow() {
            DownloadStatus::Cancelled
        } else {
            DownloadStatus::Failed { message }
        };
    }

    fn cancel(&self) -> DownloadStatus {
        let mut status = self.status.lock().unwrap();
        if status.active() {
            self.cancel.send_replace(true);
            *status = DownloadStatus::Cancelling;
        }
        status.clone()
    }

    async fn request<T>(
        &self,
        future: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let mut cancel = self.cancel.subscribe();
        tokio::select! {
            biased;
            _ = cancel.wait_for(|cancelled| *cancelled) => Err("Download cancelled.".into()),
            result = future => result,
        }
    }
}

pub(super) enum Source {
    Pinned,
    #[cfg(test)]
    Fixture {
        length: Option<u64>,
        chunks: tokio::sync::mpsc::Receiver<Result<Bytes, String>>,
        opened: Arc<std::sync::atomic::AtomicUsize>,
    },
}

enum Body {
    Http(reqwest::Response),
    #[cfg(test)]
    Fixture(tokio::sync::mpsc::Receiver<Result<Bytes, String>>),
}

impl Source {
    async fn open(self, outline: &OutlinePin) -> Result<(Option<u64>, Body), String> {
        match self {
            Self::Pinned => {
                let client = reqwest::Client::builder()
                    .https_only(true)
                    .tls_backend_native()
                    .min_tls_version(reqwest::tls::Version::TLS_1_2)
                    .redirect(reqwest::redirect::Policy::none())
                    .retry(reqwest::retry::never())
                    .connect_timeout(Duration::from_secs(10))
                    .read_timeout(Duration::from_secs(15))
                    .timeout(Duration::from_secs(90))
                    .build()
                    .map_err(network_error)?;
                let response = client
                    .get(outline.url)
                    .header(reqwest::header::ACCEPT_ENCODING, "identity")
                    .send()
                    .await
                    .map_err(network_error)?;
                if response.status() != reqwest::StatusCode::OK {
                    return Err(format!(
                        "Font download failed (HTTP {}).",
                        response.status().as_u16()
                    ));
                }
                Ok((response.content_length(), Body::Http(response)))
            }
            #[cfg(test)]
            Self::Fixture {
                length,
                chunks,
                opened,
            } => {
                opened.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                Ok((length, Body::Fixture(chunks)))
            }
        }
    }
}

impl Body {
    async fn chunk(&mut self) -> Result<Option<Bytes>, String> {
        match self {
            Self::Http(response) => response.chunk().await.map_err(network_error),
            #[cfg(test)]
            Self::Fixture(chunks) => chunks.recv().await.transpose(),
        }
    }
}

fn network_error(error: reqwest::Error) -> String {
    format!("Font download failed: {error}")
}

pub(super) enum CacheEntry {
    Missing,
    Invalid,
    Ready(Vec<u8>),
}

pub(super) struct Cache {
    root: PathBuf,
    jobs: Mutex<HashMap<PresetId, Arc<Job>>>,
}

fn validate(outline: &OutlinePin, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() != outline.bytes || format!("{:x}", Sha256::digest(bytes)) != outline.sha256 {
        return Err("The outline size or SHA-256 does not match the preset.".into());
    }
    let faces = inspect_faces(bytes).map_err(|error| error.to_string())?;
    let wanted = &outline.face;
    if faces.iter().any(|face| {
        face.index == wanted.index
            && face.family == wanted.family
            && face.style == wanted.style
            && face.version.as_deref() == Some(wanted.version_name)
            && face.format == wanted.format
    }) {
        Ok(())
    } else {
        Err("The outline face identity does not match the preset.".into())
    }
}

fn io_error(error: io::Error) -> String {
    format!("Cannot access the preset outline cache: {error}")
}

impl Cache {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            root,
            jobs: Mutex::new(HashMap::new()),
        }
    }

    pub(super) fn lookup(&self, outline: &OutlinePin) -> Result<CacheEntry, String> {
        let Some(root) = self.existing_root()? else {
            return Ok(CacheEntry::Missing);
        };
        let path = Self::outline_path(&root, outline);
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(CacheEntry::Missing)
            }
            Err(error) => return Err(io_error(error)),
        };
        if !metadata.is_file()
            || metadata.len() != outline.bytes as u64
            || outline.bytes > MAX_OUTLINE_BYTES
        {
            return Ok(CacheEntry::Invalid);
        }
        let file = match filesystem::open_file(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(CacheEntry::Missing)
            }
            Err(error) => return Err(io_error(error)),
        };
        let mut bytes = Vec::with_capacity(outline.bytes);
        file.take(outline.bytes as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        match validate(outline, &bytes) {
            Ok(()) => Ok(CacheEntry::Ready(bytes)),
            Err(_) => Ok(CacheEntry::Invalid),
        }
    }

    fn existing_root(&self) -> Result<Option<PathBuf>, String> {
        match fs::symlink_metadata(&self.root) {
            Ok(metadata) if metadata.is_dir() => {
                self.root.canonicalize().map(Some).map_err(io_error)
            }
            Ok(_) => Err("The preset outline cache path is not an application directory.".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io_error(error)),
        }
    }

    fn outline_path(root: &Path, outline: &OutlinePin) -> PathBuf {
        root.join(format!("{}.outline", outline.sha256))
    }

    pub(super) fn start(
        self: &Arc<Self>,
        id: PresetId,
        outline: &'static OutlinePin,
        source: Source,
    ) -> Result<DownloadStatus, String> {
        let runtime = Handle::try_current().map_err(|error| error.to_string())?;
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(job) = jobs.get(&id) {
            let status = job.status.lock().unwrap().clone();
            if status.active() {
                return Ok(status);
            }
        }
        let job = Arc::new(Job::new());
        jobs.insert(id, Arc::clone(&job));
        let cache = Arc::clone(self);
        runtime.spawn(async move {
            if let Err(error) = cache.transfer(outline, source, Arc::clone(&job)).await {
                job.fail(error);
            }
        });
        Ok(DownloadStatus::Checking)
    }

    pub(super) fn status(&self, id: PresetId) -> Option<DownloadStatus> {
        let job = self.jobs.lock().unwrap().get(&id).cloned()?;
        let status = job.status.lock().unwrap().clone();
        Some(status)
    }

    pub(super) fn cancel(&self, id: PresetId) -> Option<DownloadStatus> {
        let job = self.jobs.lock().unwrap().get(&id).cloned()?;
        Some(job.cancel())
    }

    async fn transfer(
        self: Arc<Self>,
        outline: &'static OutlinePin,
        source: Source,
        job: Arc<Job>,
    ) -> Result<(), String> {
        let cache = Arc::clone(&self);
        let cached = tokio::task::spawn_blocking(move || cache.lookup(outline))
            .await
            .map_err(|error| error.to_string())??;
        if matches!(cached, CacheEntry::Ready(_)) {
            return job.update(DownloadStatus::Ready);
        }
        if outline.bytes == 0 || outline.bytes > MAX_OUTLINE_BYTES {
            return Err("The preset outline size exceeds the supported limit.".into());
        }
        job.update(DownloadStatus::Downloading {
            received: 0,
            total: outline.bytes,
        })?;
        let (length, mut response) = job.request(source.open(outline)).await?;
        if length.is_some_and(|size| size != outline.bytes as u64) {
            return Err("The server reported a different outline size.".into());
        }
        let mut bytes = Vec::with_capacity(outline.bytes);
        while let Some(chunk) = job.request(response.chunk()).await? {
            if chunk.len() > outline.bytes - bytes.len() {
                return Err("The downloaded outline exceeds the expected size.".into());
            }
            bytes.extend_from_slice(&chunk);
            job.update(DownloadStatus::Downloading {
                received: bytes.len(),
                total: outline.bytes,
            })?;
        }
        job.update(DownloadStatus::Verifying)?;
        tokio::task::spawn_blocking(move || self.publish(outline, &bytes, &job))
            .await
            .map_err(|error| error.to_string())?
    }

    fn publish(&self, outline: &OutlinePin, bytes: &[u8], job: &Job) -> Result<(), String> {
        validate(outline, bytes)?;
        job.update(DownloadStatus::Verifying)?;
        fs::create_dir_all(&self.root).map_err(io_error)?;
        let root = self
            .existing_root()?
            .ok_or("The preset outline cache disappeared.")?;
        cleanup_interrupted_files(&root);
        let notice = format!(
            "{}\n{}\n{}\n\n{}",
            outline.filename, outline.copyright, outline.license_url, outline.license_notice
        );
        let license = temporary_file(&root, notice.as_bytes())?;
        let font = temporary_file(&root, bytes)?;

        // Cancellation and publication share this lock. A cancelled job can never publish an outline.
        // Concurrent app instances can only replace a cache file with the same verified bytes.
        let mut status = job.status.lock().unwrap();
        if *job.cancel.borrow() {
            return Err("Download cancelled.".into());
        }
        license
            .persist(root.join(format!("{}.license.txt", outline.sha256)))
            .map_err(|error| io_error(error.error))?;
        font.persist(Self::outline_path(&root, outline))
            .map_err(|error| io_error(error.error))?;
        *status = DownloadStatus::Ready;
        Ok(())
    }
}

fn temporary_file(root: &Path, bytes: &[u8]) -> Result<NamedTempFile, String> {
    let mut file = tempfile::Builder::new()
        .prefix(PART_PREFIX)
        .suffix(PART_SUFFIX)
        .tempfile_in(root)
        .map_err(io_error)?;
    file.write_all(bytes)
        .and_then(|()| file.as_file().sync_all())
        .map_err(io_error)?;
    Ok(file)
}

fn cleanup_interrupted_files(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(PART_PREFIX) || !name.ends_with(PART_SUFFIX) {
            continue;
        }
        let path = entry.path();
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        let age = metadata
            .modified()
            .ok()
            .and_then(|time| SystemTime::now().duration_since(time).ok());
        if metadata.is_file()
            && age.is_some_and(|elapsed| elapsed > Duration::from_secs(24 * 60 * 60))
        {
            let _ = fs::remove_file(path);
        }
    }
}
