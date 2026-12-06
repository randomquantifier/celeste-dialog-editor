mod cache;
mod registry;
#[cfg(test)]
mod tests;

pub use cache::DownloadStatus;
pub use registry::{preset_for_target, Availability, PresetId, Profile, PRESETS};

use crate::fontgen::{inspect_faces, BitmapTarget, FaceInfo, MAX_OUTLINE_BYTES};
use cache::{Cache, CacheEntry, Source};
use serde::Serialize;
use std::{
    io::Read,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PresetStatus {
    DownloadRequired,
    Ready,
    InvalidCache,
    Unverified,
    LicensingUnavailable,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetSummary {
    pub id: PresetId,
    pub label: &'static str,
    pub family: &'static str,
    pub status: PresetStatus,
    pub version: Option<&'static str>,
    pub download_bytes: Option<usize>,
    pub license: Option<&'static str>,
}

#[derive(Clone, Serialize)]
pub struct LocalOutline {
    pub id: String,
    pub name: String,
    pub faces: Vec<FaceInfo>,
}

pub struct FontSources {
    cache: Arc<Cache>,
    local: Mutex<Option<(LocalOutline, Arc<[u8]>)>>,
}

impl FontSources {
    pub fn new(root: PathBuf) -> Self {
        Self {
            cache: Arc::new(Cache::new(root)),
            local: Mutex::new(None),
        }
    }

    pub fn presets(&self) -> Result<Vec<PresetSummary>, String> {
        PRESETS
            .iter()
            .map(|preset| {
                let (status, outline) = match preset.availability {
                    Availability::Accepted(profile) => {
                        let status = match self.cache.lookup(&profile.outline)? {
                            CacheEntry::Missing => PresetStatus::DownloadRequired,
                            CacheEntry::Invalid => PresetStatus::InvalidCache,
                            CacheEntry::Ready(_) => PresetStatus::Ready,
                        };
                        (status, Some(&profile.outline))
                    }
                    Availability::Unverified => (PresetStatus::Unverified, None),
                    Availability::LicensingUnavailable => {
                        (PresetStatus::LicensingUnavailable, None)
                    }
                };
                Ok(PresetSummary {
                    id: preset.id,
                    label: preset.label,
                    family: preset.family,
                    status,
                    version: outline.map(|pin| pin.version),
                    download_bytes: outline.map(|pin| pin.bytes),
                    license: outline.map(|pin| pin.license),
                })
            })
            .collect()
    }

    /// Start a transfer only in response to an explicit download request.
    pub fn start_download(&self, id: PresetId) -> Result<DownloadStatus, String> {
        let outline = &id
            .profile()
            .ok_or("This font preset is unavailable.")?
            .outline;
        self.cache.start(id, outline, Source::Pinned)
    }

    pub fn download_status(&self, id: PresetId) -> Option<DownloadStatus> {
        self.cache.status(id)
    }

    pub fn cancel_download(&self, id: PresetId) -> Option<DownloadStatus> {
        self.cache.cancel(id)
    }

    /// Resolve a matching preset and its already verified outline. This operation is offline.
    pub fn cached_preset(
        &self,
        target: &BitmapTarget<'_>,
    ) -> Result<Option<(&'static Profile, Vec<u8>)>, String> {
        let Some(profile) = preset_for_target(target).and_then(PresetId::profile) else {
            return Ok(None);
        };
        match self.cache.lookup(&profile.outline)? {
            CacheEntry::Ready(bytes) => Ok(Some((profile, bytes))),
            CacheEntry::Missing => Ok(None),
            CacheEntry::Invalid => {
                Err("The cached outline failed validation. Download the preset again.".into())
            }
        }
    }

    /// Keep the last user-selected outline in memory without installing or caching the file.
    pub fn select_local(&self, name: String, reader: impl Read) -> Result<LocalOutline, String> {
        let mut bytes = Vec::new();
        reader
            .take(MAX_OUTLINE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        let faces = inspect_faces(&bytes).map_err(|error| error.to_string())?;
        let outline = LocalOutline {
            id: Uuid::new_v4().to_string(),
            name,
            faces,
        };
        *self.local.lock().unwrap() = Some((outline.clone(), bytes.into()));
        Ok(outline)
    }

    pub fn local_outline(&self, id: &str) -> Option<Arc<[u8]>> {
        self.local
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(outline, _)| outline.id == id)
            .map(|(_, bytes)| Arc::clone(bytes))
    }
}
