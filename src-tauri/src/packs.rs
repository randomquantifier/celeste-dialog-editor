use crate::{
    everest::{self, name_order, path_name, Metadata},
    filesystem,
    project::{has_extension, index, read, safe_route, Index, READ_LIMIT},
};
use flate2::read::DeflateDecoder;
use indexmap::IndexMap;
use rawzip::{
    CompressionMethod, FileReader, ZipArchive, ZipArchiveEntryWayfinder, ZipFileHeaderRecord,
    RECOMMENDED_BUFFER_SIZE,
};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::SystemTime,
};

type Result<T> = std::result::Result<T, String>;
const MANIFEST_LIMIT: usize = 1024 * 1024;
const ENTRY_LIMIT: usize = 1_000_000;

pub struct Pack {
    path: PathBuf,
    pub label: String,
    pub assets: Index,
    archive: Option<ArchiveIndex>,
}

impl Pack {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub fn read(&self, route: &str, limit: usize) -> Result<Option<Vec<u8>>> {
        let key = route.to_lowercase();
        let Some(name) = self.assets.get(&key) else {
            return Ok(None);
        };
        if let Some(archive) = &self.archive {
            let (_, entry) = &archive.entries[&key];
            if entry.location.uncompressed_size_hint() > limit as u64 {
                return Err("Archive entry exceeds the size limit.".into());
            }
            let mut scratch = vec![0; RECOMMENDED_BUFFER_SIZE];
            let (file, fingerprint) = open_archive(&self.path, &mut scratch)?;
            if fingerprint != archive.fingerprint {
                return Err("Resource archive changed on disk. Refresh the project.".into());
            }
            let bytes = entry.read(&file, limit)?;
            if Fingerprint::at_path(&self.path)? != fingerprint {
                return Err("Resource archive changed on disk. Refresh the project.".into());
            }
            Ok(Some(bytes))
        } else {
            read(&self.path, name, limit).map(Some).map_err(display)
        }
    }

    pub fn asset(&self, route: &str) -> Result<Option<Vec<u8>>> {
        self.read(route, READ_LIMIT)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct Fingerprint {
    length: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
    #[cfg(windows)]
    identity: (u64, [u8; 16]),
}

impl Fingerprint {
    fn from_file(file: &fs::File) -> Result<Self> {
        #[cfg(unix)]
        return Ok(Self::from_metadata(&file.metadata().map_err(display)?));
        #[cfg(windows)]
        {
            let info = file.metadata().map_err(display)?;
            Ok(Self {
                length: info.len(),
                modified: info.modified().ok(),
                identity: filesystem::file_id(file).map_err(display)?,
            })
        }
    }

    fn at_path(path: &Path) -> Result<Self> {
        #[cfg(unix)]
        return Ok(Self::from_metadata(
            &fs::symlink_metadata(path).map_err(display)?,
        ));
        #[cfg(windows)]
        Self::from_file(&filesystem::open_file(path).map_err(display)?)
    }

    #[cfg(unix)]
    fn from_metadata(info: &fs::Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self {
            length: info.len(),
            modified: info.modified().ok(),
            identity: (info.dev(), info.ino(), info.ctime(), info.ctime_nsec()),
        }
    }
}

struct Member {
    location: ZipArchiveEntryWayfinder,
    method: CompressionMethod,
    encrypted: bool,
}

impl From<&ZipFileHeaderRecord<'_>> for Member {
    fn from(record: &ZipFileHeaderRecord<'_>) -> Self {
        Self {
            location: record.wayfinder(),
            method: record.compression_method(),
            encrypted: record.flags().is_encrypted() || record.flags().has_strong_encryption(),
        }
    }
}

impl Member {
    fn read(&self, zip: &ZipArchive<FileReader>, limit: usize) -> Result<Vec<u8>> {
        let size = self.location.uncompressed_size_hint();
        if size > limit as u64 {
            return Err("Archive entry exceeds the size limit.".into());
        }
        if self.location.compressed_size_hint() > limit as u64 + 1024 * 1024 {
            return Err("Compressed archive entry exceeds the size limit.".into());
        }
        if self.encrypted {
            return Err("Encrypted archive entries are unsupported.".into());
        }
        let entry = zip.get_entry(self.location).map_err(display)?;
        if entry.compressed_data_range().1 > zip.directory_offset() {
            return Err("Archive entry overlaps the central directory.".into());
        }
        let mut bytes = Vec::with_capacity((size as usize).min(64 * 1024));
        let reader = entry.reader();
        match self.method {
            CompressionMethod::STORE => entry
                .verifying_reader(reader)
                .take(size + 1)
                .read_to_end(&mut bytes),
            CompressionMethod::DEFLATE => entry
                .verifying_reader(DeflateDecoder::new(reader))
                .take(size + 1)
                .read_to_end(&mut bytes),
            _ => return Err("Unsupported ZIP compression method.".into()),
        }
        .map_err(display)?;
        if bytes.len() as u64 != size {
            return Err("Invalid archive entry size.".into());
        }
        Ok(bytes)
    }
}

struct ArchiveIndex {
    fingerprint: Fingerprint,
    entries: IndexMap<String, (String, Member)>,
    next: u64,
    scanned: usize,
    complete: bool,
}

impl ArchiveIndex {
    fn scan(
        &mut self,
        archive: &ZipArchive<FileReader>,
        buffer: &mut [u8],
        stop_at_manifest: bool,
    ) -> Result<Option<Member>> {
        if self.complete {
            return Ok(None);
        }
        let mut records = archive.entries_from(buffer, self.next);
        while let Some(record) = records
            .next_entry()
            .map_err(|err| format!("Invalid central directory: {err}"))?
        {
            self.scanned += 1;
            if self.scanned > ENTRY_LIMIT {
                return Err("Archive has too many entries.".into());
            }
            if record.external_attributes() >> 16 & 0xf000 == 0xa000 {
                continue;
            }
            let name = zip_name(&record);
            if !safe_route(&name) {
                continue;
            }
            if stop_at_manifest && metadata_name(&name) {
                let manifest = Member::from(&record);
                self.next = records.next_offset();
                return Ok(Some(manifest));
            }
            let key = name.to_lowercase();
            if is_asset(&key) {
                self.entries
                    .entry(key)
                    .or_insert_with(|| (name, Member::from(&record)));
            }
        }
        if self.scanned as u64 != archive.entries_hint() {
            return Err("Unexpected entry count in central directory.".into());
        }
        self.complete = true;
        Ok(None)
    }
}

fn open_archive(path: &Path, buffer: &mut [u8]) -> Result<(ZipArchive<FileReader>, Fingerprint)> {
    if path.canonicalize().map_err(display)? != path
        || !path.symlink_metadata().map_err(display)?.is_file()
    {
        return Err("Resource archive path changed. Refresh the project.".into());
    }
    let file = filesystem::open_file(path).map_err(display)?;
    let fingerprint = Fingerprint::from_file(&file)?;
    let archive = ZipArchive::from_file(file, buffer).map_err(display)?;
    if archive.end_offset() != fingerprint.length {
        let expected = fingerprint
            .length
            .saturating_sub(archive.eocd_offset() + 22);
        return Err(format!(
            "Error: Invalid comment length. Expected: {expected}. Found: {}",
            archive.comment().remaining()
        ));
    }
    Ok((archive, fingerprint))
}

fn zip_name(record: &ZipFileHeaderRecord<'_>) -> String {
    let path = record.file_path();
    let raw = path.as_ref();
    let unicode = record.extra_fields().find_map(|(id, data)| {
        (id.as_u16() == 0x7075
            && data.len() >= 6
            && data[0] == 1
            && u32::from_le_bytes(data[1..5].try_into().unwrap()) == crc32fast::hash(raw))
        .then(|| String::from_utf8_lossy(&data[5..]))
    });
    let name = if let Some(name) = unicode {
        name.into_owned()
    } else if record.flags().is_utf8() {
        String::from_utf8_lossy(raw).into_owned()
    } else {
        // IBM code page 437 is the default for ZIP filenames without the UTF-8 flag.
        raw.iter()
            .map(|&b| {
                if b < 128 {
                    b as char
                } else {
                    CP437[(b - 128) as usize]
                }
            })
            .collect()
    };
    name.replace('\\', "/")
}

fn is_asset(name: &str) -> bool {
    if let Some(dialog) = name.strip_prefix("dialog/") {
        return (!dialog.contains('/') && dialog.ends_with(".txt"))
            || has_extension(dialog, &["fnt", "png"]);
    }
    name.strip_prefix("graphics/").is_some_and(|path| {
        path.rsplit('/').next() == Some("portraits.xml")
            || path
                .strip_prefix("atlases/gui/")
                .is_some_and(|name| !name.contains('/') && name.ends_with(".png"))
            || ["atlases/portraits/", "atlases/gui/emoji/"]
                .iter()
                .any(|prefix| {
                    path.strip_prefix(prefix)
                        .is_some_and(|name| name.ends_with(".png"))
                })
    })
}

pub fn metadata_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("everest.yaml") || name.eq_ignore_ascii_case("everest.yml")
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

enum Source {
    Folder,
    Archive(Option<ArchiveIndex>),
}

fn inspect(path: &Path) -> Result<(Metadata, Source)> {
    let canonical = path.canonicalize().map_err(display)?;
    if canonical != path {
        return Err("Resource pack path changed. Choose it again in Settings.".into());
    }
    let info = fs::metadata(&canonical).map_err(display)?;
    let folder = info.is_dir();
    if !folder && !(info.is_file() && has_extension(&path_name(&canonical), &["zip"])) {
        return Err("Select a resource directory or ZIP.".into());
    }
    let mut source = if folder {
        Source::Folder
    } else {
        Source::Archive(None)
    };
    let bytes = if folder {
        folder_manifest(&canonical)
    } else {
        archive_manifest(&canonical, &mut source)
    };
    let modules = bytes.and_then(|bytes| match bytes {
        None => Ok(Vec::new()),
        Some(bytes) => everest::parse_modules(&bytes).and_then(|modules| {
            if modules.is_empty() {
                Err("Everest metadata declares no modules.".into())
            } else {
                Ok(modules)
            }
        }),
    });
    let (modules, issue) = match modules {
        Ok(modules) => (modules, None),
        Err(err) => (
            Vec::new(),
            Some(format!("{} · {err}", path_name(&canonical))),
        ),
    };
    Ok((
        Metadata {
            path: canonical,
            modules,
            issue,
        },
        source,
    ))
}

fn folder_manifest(path: &Path) -> Result<Option<Vec<u8>>> {
    for entry in fs::read_dir(path).map_err(display)? {
        let entry = entry.map_err(display)?;
        if entry.file_type().map_err(display)?.is_file() {
            let name = entry.file_name();
            if let Some(name) = name.to_str().filter(|name| metadata_name(name)) {
                return read(path, name, MANIFEST_LIMIT).map(Some).map_err(display);
            }
        }
    }
    Ok(None)
}

fn archive_manifest(path: &Path, source: &mut Source) -> Result<Option<Vec<u8>>> {
    let mut buffer = vec![0; RECOMMENDED_BUFFER_SIZE];
    let (archive, fingerprint) = open_archive(path, &mut buffer)?;
    let mut index = ArchiveIndex {
        fingerprint,
        entries: IndexMap::new(),
        next: archive.directory_offset(),
        scanned: 0,
        complete: false,
    };
    let manifest = index.scan(&archive, &mut buffer, true)?;
    *source = Source::Archive(Some(index));
    manifest
        .map(|member| member.read(&archive, MANIFEST_LIMIT))
        .transpose()
}

fn folder_assets(path: &Path) -> Result<Index> {
    let mut assets = IndexMap::new();
    for (folder, recursive) in [
        ("Dialog", true),
        ("Graphics", true),
        ("Graphics/Atlases/Portraits", true),
        ("Graphics/Atlases/Gui", false),
        ("Graphics/Atlases/Gui/emoji", true),
    ] {
        for file in index(path, folder, recursive, |relative| {
            is_asset(&format!("{folder}/{relative}").to_lowercase())
        })?
        .into_values()
        {
            let name = format!("{folder}/{file}");
            assets.entry(name.to_lowercase()).or_insert(name);
        }
    }
    Ok(assets)
}

fn mount(metadata: &Metadata, source: Source) -> Result<Pack> {
    let (assets, archive) = match source {
        Source::Folder => (folder_assets(&metadata.path)?, None),
        Source::Archive(Some(mut index)) => {
            if !index.complete {
                let mut buffer = vec![0; RECOMMENDED_BUFFER_SIZE];
                let (archive, fingerprint) = open_archive(&metadata.path, &mut buffer)?;
                if index.fingerprint != fingerprint {
                    return Err("Resource archive changed on disk. Refresh the project.".into());
                }
                index.scan(&archive, &mut buffer, false)?;
            }
            let assets = index
                .entries
                .iter()
                .map(|(key, (name, _))| (key.clone(), name.clone()))
                .collect();
            (assets, Some(index))
        }
        Source::Archive(None) => {
            return Err(metadata
                .issue
                .clone()
                .unwrap_or_else(|| "Invalid archive.".into()))
        }
    };
    Ok(Pack {
        path: metadata.path.clone(),
        label: metadata.label(),
        assets,
        archive,
    })
}

// Parallel I/O in submission order keeps resolution deterministic when jobs finish out of order.
fn map_limited<T: Send, R: Send>(
    items: Vec<T>,
    limit: usize,
    operation: impl Fn(T) -> R + Sync,
) -> Vec<R> {
    let count = limit.min(items.len());
    let queue = Mutex::new(items.into_iter().enumerate());
    thread::scope(|scope| {
        let workers: Vec<_> = (0..count)
            .map(|_| {
                scope.spawn(|| {
                    let mut out = Vec::new();
                    loop {
                        let job = queue.lock().unwrap().next();
                        let Some((i, item)) = job else { return out };
                        out.push((i, operation(item)));
                    }
                })
            })
            .collect();
        let mut out: Vec<_> = workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap())
            .collect();
        out.sort_unstable_by_key(|(i, _)| *i);
        out.into_iter().map(|(_, result)| result).collect()
    })
}

pub struct Resources {
    pub layers: Vec<Pack>,
    pub warnings: Vec<String>,
    pub log: Vec<String>,
}

pub fn discover(content: &Path, editable: &Path, extras: &[PathBuf]) -> Result<Resources> {
    let mods = content.parent().unwrap_or(content).join("Mods");
    let (active, source) = inspect(editable)?;
    let mut known = HashSet::from([active.path.clone()]);
    let mut warnings: Vec<_> = active.issue.iter().cloned().collect();
    let mut sources = HashMap::from([(0, source)]);
    let mut packs = vec![active];
    let mut log = Vec::new();
    let mut manual = Vec::new();

    for path in extras {
        match inspect(path) {
            Ok((pack, source)) if known.insert(pack.path.clone()) => {
                warnings.extend(pack.issue.iter().cloned());
                manual.push((pack, source));
            }
            Ok(_) => {}
            Err(err) => warnings.push(format!("{} · {err}", path_name(path))),
        }
    }
    let mut candidates = Vec::new();
    match fs::read_dir(&mods) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(display)?;
                let kind = entry.file_type().map_err(display)?;
                let path = entry.path();
                if (kind.is_dir() || (kind.is_file() && has_extension(&path_name(&path), &["zip"])))
                    && !known.contains(&path)
                {
                    candidates.push(path);
                }
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(display(err)),
    }
    candidates.sort_by(|a, b| name_order(&path_name(a), &path_name(b)));
    for (path, result) in map_limited(candidates, 16, |path| {
        let result = inspect(&path);
        (path, result)
    }) {
        match result {
            Ok((pack, source)) => {
                log.extend(pack.issue.iter().cloned());
                if !pack.modules.is_empty() && known.insert(pack.path.clone()) {
                    sources.insert(packs.len(), source);
                    packs.push(pack);
                }
            }
            Err(err) => log.push(format!("{} · {err}", path_name(&path))),
        }
    }
    let explicit: Vec<_> = (packs.len()..packs.len() + manual.len()).collect();
    for (pack, source) in manual {
        sources.insert(packs.len(), source);
        packs.push(pack);
    }
    let (plan, mut diagnostics) = everest::resolve(&packs, &explicit);
    diagnostics.append(&mut warnings);
    let jobs: Vec<_> = plan
        .iter()
        .map(|id| (*id, sources.remove(id).unwrap()))
        .collect();
    let mut layers = Vec::new();
    for (id, result) in plan.into_iter().zip(map_limited(jobs, 6, |(id, source)| {
        mount(&packs[id], source)
    })) {
        match result {
            Ok(pack) => layers.push(pack),
            Err(err) => {
                diagnostics.push(format!(
                    "{} · Asset indexing failed · {err}",
                    path_name(&packs[id].path)
                ));
                if id == 0 {
                    layers.push(Pack {
                        path: packs[0].path.clone(),
                        label: packs[0].label(),
                        assets: Index::new(),
                        archive: None,
                    });
                }
            }
        }
    }
    Ok(Resources {
        layers,
        warnings: diagnostics,
        log,
    })
}

const CP437: [char; 128] = [
    'Ç', 'ü', 'é', 'â', 'ä', 'à', 'å', 'ç', 'ê', 'ë', 'è', 'ï', 'î', 'ì', 'Ä', 'Å', 'É', 'æ', 'Æ',
    'ô', 'ö', 'ò', 'û', 'ù', 'ÿ', 'Ö', 'Ü', '¢', '£', '¥', '₧', 'ƒ', 'á', 'í', 'ó', 'ú', 'ñ', 'Ñ',
    'ª', 'º', '¿', '⌐', '¬', '½', '¼', '¡', '«', '»', '░', '▒', '▓', '│', '┤', '╡', '╢', '╖', '╕',
    '╣', '║', '╗', '╝', '╜', '╛', '┐', '└', '┴', '┬', '├', '─', '┼', '╞', '╟', '╚', '╔', '╩', '╦',
    '╠', '═', '╬', '╧', '╨', '╤', '╥', '╙', '╘', '╒', '╓', '╫', '╪', '┘', '┌', '█', '▄', '▌', '▐',
    '▀', 'α', 'ß', 'Γ', 'π', 'Σ', 'σ', 'µ', 'τ', 'Φ', 'Θ', 'Ω', 'δ', '∞', 'φ', 'ε', '∩', '≡', '±',
    '≥', '≤', '⌠', '⌡', '÷', '≈', '°', '∙', '·', '√', 'ⁿ', '²', '■', ' ',
];

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs::File, io::Write};

    fn write_zip(path: &Path, records: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut zip = rawzip::ZipArchiveWriter::new(file);
        for (name, bytes) in records {
            let (mut file, config) = zip
                .new_file(name)
                .compression_method(CompressionMethod::DEFLATE)
                .start()
                .unwrap();
            let mut encoder = config.wrap(flate2::write::DeflateEncoder::new(
                &mut file,
                flate2::Compression::fast(),
            ));
            encoder.write_all(bytes).unwrap();
            let (encoder, descriptor) = encoder.finish().unwrap();
            encoder.finish().unwrap();
            file.finish(descriptor).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn lazy_archive_reads_keep_first_winner_and_refresh_fingerprints() {
        let root = tempfile::tempdir().unwrap();
        let canonical = root.path().canonicalize().unwrap();
        let content = canonical.join("Content");
        let active = canonical.join("Active");
        let mods = canonical.join("Mods");
        for folder in [&active, &mods] {
            fs::create_dir(folder).unwrap();
        }
        fs::write(
            active.join("everest.yaml"),
            "Name: Active\nDependencies: [{Name: ActualName}]",
        )
        .unwrap();
        let zip = mods.join("filename.zip");
        let portrait = "Graphics/Atlases/Portraits/probe/idle00.png";
        let windows = portrait.replace('/', "\\");
        write_zip(
            &zip,
            &[
                (&windows, b"first"),
                ("everest.yaml", b"Name: ActualName\nVersion: 1.2"),
                (portrait, b"duplicate"),
                ("Graphics/Atlases/Portraits/../../../outside.png", b"unsafe"),
                ("Dialog/English.txt", b"DEPENDENCY=first"),
            ],
        );
        let extra = canonical.join("manual.zip");
        write_zip(&extra, &[(portrait, b"override")]);
        let resources = discover(&content, &active, std::slice::from_ref(&extra)).unwrap();
        assert!(resources.warnings.is_empty(), "{:?}", resources.warnings);
        assert_eq!(
            resources
                .layers
                .iter()
                .map(|pack| pack.label.as_str())
                .collect::<Vec<_>>(),
            ["ActualName", "manual.zip", "Active"]
        );
        let dependency = &resources.layers[0];
        assert_eq!(dependency.asset(portrait).unwrap().unwrap(), b"first");
        assert_eq!(
            resources.layers[1].asset(portrait).unwrap().unwrap(),
            b"override"
        );
        assert_eq!(dependency.assets.len(), 2);
        assert!(dependency.read(portrait, 3).is_err());

        let replacement = canonical.join("replacement.zip");
        write_zip(
            &replacement,
            &[
                ("everest.yaml", b"Name: ActualName"),
                (portrait, b"updated"),
            ],
        );
        fs::rename(replacement, &zip).unwrap();
        assert!(dependency.asset(portrait).unwrap_err().contains("Refresh"));
        let refreshed = discover(&content, &active, &[extra]).unwrap();
        assert_eq!(
            refreshed.layers[0].asset(portrait).unwrap().unwrap(),
            b"updated"
        );
    }
    #[test]
    fn separates_unrelated_discovery_errors_from_selected_index_failures() {
        let root = tempfile::tempdir().unwrap();
        let canonical = root.path().canonicalize().unwrap();
        let content = canonical.join("Content");
        let active = canonical.join("Active");
        let mods = canonical.join("Mods");
        for folder in [&active, &mods] {
            fs::create_dir(folder).unwrap();
        }
        fs::write(
            active.join("everest.yaml"),
            "Name: Active\nDependencies: [{Name: LaterBroken}]",
        )
        .unwrap();

        let unrelated = mods.join("Unrelated.zip");
        write_zip(&unrelated, &[("everest.yaml", b"Name: Unrelated")]);
        File::options()
            .append(true)
            .open(unrelated)
            .unwrap()
            .write_all(&[0])
            .unwrap();

        let broken = mods.join("LaterBroken.zip");
        write_zip(
            &broken,
            &[
                ("everest.yaml", b"Name: LaterBroken"),
                ("Dialog/English.txt", b"unused"),
            ],
        );
        let mut buffer = vec![0; RECOMMENDED_BUFFER_SIZE];
        let (archive, _) = open_archive(&broken.canonicalize().unwrap(), &mut buffer).unwrap();
        let mut entries = archive.entries(&mut buffer);
        let _ = entries.next_entry().unwrap().unwrap();
        let offset = entries.next_offset() as usize;
        let mut bytes = fs::read(&broken).unwrap();
        bytes[offset..offset + 4].fill(0);
        fs::write(&broken, bytes).unwrap();

        let resources = discover(&content, &active, &[]).unwrap();
        assert_eq!(resources.layers.len(), 1);
        assert_eq!(resources.log.len(), 1);
        assert!(resources.log[0].starts_with("Unrelated.zip · Error: Invalid comment length"));
        assert_eq!(resources.warnings.len(), 1);
        assert!(resources.warnings[0]
            .starts_with("LaterBroken.zip · Asset indexing failed · Invalid central directory"));
    }
}
