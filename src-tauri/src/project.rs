use crate::{
    everest::name_order,
    filesystem,
    packs::{self, Pack},
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use uuid::Uuid;

pub const SAVE_LIMIT: usize = 16 * 1024 * 1024;
pub(crate) const READ_LIMIT: usize = 80 * 1024 * 1024;
const CONFLICT: &str =
    "This dialogue file changed on disk. Your edits are still open. Copy them before reopening the project.";
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Paths {
    pub content: PathBuf,
    #[serde(rename = "mod")]
    pub editable: PathBuf,
    #[serde(default)]
    pub extras: Vec<PathBuf>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub id: String,
    pub paths: Paths,
    pub languages: Vec<String>,
    pub manifest: Manifest,
    pub dependency_warnings: Vec<String>,
    pub discovery_log: Vec<String>,
    pub id_template_suggestions: IdTemplateSuggestions,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdTemplateSuggestions {
    map_paths: Vec<String>,
    collab_id: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct Manifest {
    content: bool,
    fonts: Vec<String>,
    layers: Vec<Layer>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    label: String,
    fonts: Vec<String>,
    gui_textures: Vec<String>,
    portraits: Vec<String>,
    portrait_xml: bool,
    portrait_definitions: Vec<String>,
    emojis: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageHeader {
    source_id: String,
    vanilla_id: String,
    revision: String,
    resource_revision: String,
    length: usize,
    vanilla_length: Option<usize>,
    dependencies: Vec<DependencyHeader>,
    resource_notes: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DependencyHeader {
    source_id: String,
    label: String,
    length: usize,
}

pub struct Project {
    pub info: ProjectInfo,
    languages: Index,
    vanilla: Index,
    fonts: Index,
    layers: Vec<Pack>,
}

#[derive(Deserialize)]
pub(crate) struct FontAssetStamp {
    pub route: String,
    pub digest: Option<String>,
}

pub(crate) fn is_font_asset(route: &str) -> bool {
    route.len() <= 4096
        && (route.starts_with("/fonts/")
            || route.starts_with("/font-textures/")
            || route == "/atlas/Gui.meta"
            || route
                .strip_prefix("/atlas/Gui")
                .is_some_and(|name| name.ends_with(".data") && !name.contains('/'))
            || route
                .strip_prefix("/layers/")
                .and_then(|name| name.split_once('/'))
                .is_some_and(|(layer, name)| {
                    layer.parse::<usize>().is_ok()
                        && (name.starts_with("fonts/") || name.starts_with("gui/"))
                }))
}

pub(crate) type Index = IndexMap<String, String>;

fn error(value: io::Error) -> String {
    value.to_string()
}

pub(crate) fn safe_route(route: &str) -> bool {
    !route.contains(['\\', '\0', ':'])
        && route
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".."))
        && Path::new(route)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

pub(crate) fn has_extension(path: &str, extensions: &[&str]) -> bool {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            extensions
                .iter()
                .any(|candidate| ext.eq_ignore_ascii_case(candidate))
        })
}

pub(crate) fn index(
    root: &Path,
    folder: &str,
    recursive: bool,
    include: impl Fn(&str) -> bool,
) -> Result<Index> {
    fn walk(
        root: &Path,
        folder: &Path,
        relative: &str,
        recursive: bool,
        include: &impl Fn(&str) -> bool,
        skip_atlases: bool,
        out: &mut Index,
    ) -> Result<()> {
        let canonical = match folder.canonicalize() {
            Ok(path) if path.starts_with(root) => path,
            Ok(_) => return Ok(()),
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
            {
                return Ok(())
            }
            Err(err) => return Err(error(err)),
        };
        let mut entries = fs::read_dir(canonical)
            .map_err(error)?
            .collect::<io::Result<Vec<_>>>()
            .map_err(error)?;
        entries.sort_by(|a, b| {
            name_order(
                &a.file_name().to_string_lossy(),
                &b.file_name().to_string_lossy(),
            )
        });
        for entry in entries {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let name = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            if !safe_route(&name) {
                continue;
            }
            let kind = entry.file_type().map_err(error)?;
            if kind.is_dir() && recursive && !(skip_atlases && name.eq_ignore_ascii_case("Atlases"))
            {
                walk(root, &entry.path(), &name, true, include, skip_atlases, out)?;
            } else if kind.is_file() && include(&name) {
                out.entry(name.to_lowercase()).or_insert(name);
            }
        }
        Ok(())
    }
    let mut out = Index::new();
    walk(
        root,
        &join_route(root, folder),
        "",
        recursive,
        &include,
        folder == "Graphics",
        &mut out,
    )?;
    Ok(out)
}

pub fn find_content(path: &Path) -> Result<PathBuf> {
    for suffix in [
        "",
        "Content",
        "Contents/Resources/Content",
        "Celeste.app/Contents/Resources/Content",
    ] {
        let candidate = join_route(path, suffix);
        if candidate.join("Dialog").is_dir() && candidate.join("Graphics").is_dir() {
            return candidate.canonicalize().map_err(error);
        }
    }
    Err(
        "Select a Celeste installation, Celeste.app, or Content folder with Dialog and Graphics."
            .into(),
    )
}

fn join_route(root: &Path, route: &str) -> PathBuf {
    root.join(route.split('/').collect::<PathBuf>())
}

fn checked_file(root: &Path, route: &str) -> io::Result<PathBuf> {
    if !safe_route(route) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid resource path.",
        ));
    }
    let path = join_route(root, route).canonicalize()?;
    if !path.starts_with(root) || !path.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Resource is outside the selected directory.",
        ));
    }
    Ok(path)
}

pub(crate) fn read(root: &Path, route: &str, limit: usize) -> io::Result<Vec<u8>> {
    let path = checked_file(root, route)?;
    let mut bytes = Vec::new();
    filesystem::open_file(&path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Resource exceeds the size limit.",
        ));
    }
    Ok(bytes)
}

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl Project {
    pub(crate) fn has_font_path(&self, path: &str) -> bool {
        let path = path.to_lowercase();
        path.strip_prefix("dialog/")
            .is_some_and(|name| self.fonts.contains_key(name))
            || self
                .layers
                .iter()
                .any(|layer| layer.assets.contains_key(&path))
    }

    pub(crate) fn font_page_conflicts(&self, path: &str, page: &str) -> bool {
        let path = path.to_lowercase();
        let gui = format!("graphics/atlases/gui/{}", page.to_lowercase());
        path.strip_prefix("dialog/")
            .is_some_and(|name| self.fonts.contains_key(name))
            || self
                .layers
                .iter()
                .any(|layer| layer.assets.contains_key(&gui))
            || self
                .layers
                .iter()
                .rev()
                .skip(1)
                .any(|layer| layer.assets.contains_key(&path))
    }

    pub(crate) fn font_asset(&self, route: &str) -> Result<Option<Vec<u8>>> {
        if !is_font_asset(route) {
            return Err("Invalid bitmap font asset route.".into());
        }
        self.asset(route)
    }

    pub(crate) fn verify_font_snapshot(
        &self,
        stamps: &[FontAssetStamp],
        language: Option<(&str, &str, &str)>,
        new_pages: &[String],
        cancelled: impl Fn() -> bool,
    ) -> Result<()> {
        let changed = || {
            "Font or dialogue resources changed on disk. Refresh the project and try again."
                .to_owned()
        };
        if stamps.len() > 4096 {
            return Err("Too many bitmap font resources for one request.".into());
        }
        if cancelled() {
            return Err(changed());
        }
        let refreshed = Self::open_selected(self.info.paths.clone()).map_err(|_| changed())?;
        let font_assets = |key: &str| {
            (key.starts_with("dialog/") && has_extension(key, &["fnt", "png"]))
                || key.starts_with("graphics/atlases/gui/")
        };
        if self.fonts != refreshed.fonts
            || self.layers.len() != refreshed.layers.len()
            || self
                .layers
                .iter()
                .zip(&refreshed.layers)
                .enumerate()
                .any(|(index, (a, b))| {
                    let existing_asset = |key: &str| {
                        font_assets(key)
                            && (index + 1 != self.layers.len()
                                || !new_pages.iter().any(|page| page == key))
                    };
                    a.path() != b.path()
                        || !a
                            .assets
                            .iter()
                            .filter(|(key, _)| existing_asset(key))
                            .eq(b.assets.iter().filter(|(key, _)| existing_asset(key)))
                })
        {
            return Err(changed());
        }
        if let Some((file, expected, resources)) = language {
            let frame = refreshed.language(file).map_err(|_| changed())?;
            let length = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
            let header: serde_json::Value =
                serde_json::from_slice(&frame[4..4 + length]).map_err(|_| changed())?;
            if header["revision"] != expected || header["resourceRevision"] != resources {
                return Err(changed());
            }
        }
        for stamp in stamps {
            if cancelled() {
                return Err(changed());
            }
            let bytes = refreshed.font_asset(&stamp.route).map_err(|_| changed())?;
            if bytes.as_deref().map(revision) != stamp.digest {
                return Err(changed());
            }
        }
        Ok(())
    }
    pub fn open_selected(paths: Paths) -> Result<Self> {
        for path in [&paths.content, &paths.editable] {
            if path.canonicalize().map_err(error)? != *path {
                return Err(
                    "A selected directory was redirected. Choose it again in the file picker."
                        .into(),
                );
            }
        }
        // Missing or unreadable extras still produce pack diagnostics in discovery.
        if paths.extras.iter().any(|path| {
            path.canonicalize()
                .is_ok_and(|canonical| canonical != *path)
        }) {
            return Err("A resource pack was redirected. Choose it again in Settings.".into());
        }
        Self::open_canonical(paths)
    }

    #[cfg(test)]
    pub fn open(mut paths: Paths) -> Result<Self> {
        paths.content = find_content(&paths.content)?;
        paths.editable = paths.editable.canonicalize().map_err(error)?;
        paths.extras = paths
            .extras
            .into_iter()
            .map(|path| path.canonicalize().unwrap_or(path))
            .collect();
        Self::open_canonical(paths)
    }

    fn open_canonical(paths: Paths) -> Result<Self> {
        if !paths.editable.is_dir()
            || paths.editable.starts_with(&paths.content)
            || paths.content.starts_with(&paths.editable)
        {
            return Err(
                "Choose a separate unpacked mod folder. The game Content folder is read-only."
                    .into(),
            );
        }
        let languages = index(&paths.editable, "Dialog", false, |p| {
            has_extension(p, &["txt"])
        })?;
        if languages.is_empty()
            && !fs::read_dir(&paths.editable).map_err(error)?.any(|entry| {
                entry.is_ok_and(|entry| {
                    entry.file_type().is_ok_and(|kind| kind.is_file())
                        && packs::metadata_name(&entry.file_name().to_string_lossy())
                })
            })
        {
            return Err(
                "Choose an unpacked mod folder containing everest.yaml or Dialog files.".into(),
            );
        }
        let vanilla = index(&paths.content, "Dialog", false, |p| {
            has_extension(p, &["txt"])
        })?;
        let fonts = index(&paths.content, "Dialog", true, |p| {
            has_extension(p, &["fnt", "png"])
        })?;
        let resources = packs::discover(&paths.content, &paths.editable, &paths.extras)?;
        let map_paths = index(&paths.editable, "Maps", true, |p| {
            has_extension(p, &["bin"])
        })
        .unwrap_or_default()
        .into_values()
        .collect();
        let collab_id = read(&paths.editable, "CollabUtils2CollabID.txt", 4096)
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .map(|text| text.trim_start_matches('\u{feff}').trim().to_owned())
            .filter(|text| !text.is_empty());
        let info = ProjectInfo {
            id: Uuid::new_v4().to_string(),
            paths,
            languages: languages.values().cloned().collect(),
            manifest: Manifest {
                content: true,
                fonts: fonts
                    .values()
                    .filter(|p| has_extension(p, &["fnt"]))
                    .cloned()
                    .collect(),
                layers: resources.layers.iter().map(Layer::from).collect(),
            },
            dependency_warnings: resources.warnings,
            discovery_log: resources.log,
            id_template_suggestions: IdTemplateSuggestions {
                map_paths,
                collab_id,
            },
        };
        Ok(Self {
            info,
            languages,
            vanilla,
            fonts,
            layers: resources.layers,
        })
    }

    fn language_name(&self, filename: &str) -> Result<&str> {
        self.languages
            .get(&filename.to_lowercase())
            .map(String::as_str)
            .ok_or_else(|| "Only indexed dialogue files in the active mod can be edited.".into())
    }

    pub fn language(&self, filename: &str) -> Result<Vec<u8>> {
        let name = self.language_name(filename)?;
        let bytes = read(
            &self.info.paths.editable,
            &format!("Dialog/{name}"),
            READ_LIMIT,
        )
        .map_err(error)?;
        let base = self.vanilla.get(&filename.to_lowercase());
        let vanilla = base
            .map(|base| {
                read(
                    &self.info.paths.content,
                    &format!("Dialog/{base}"),
                    READ_LIMIT,
                )
            })
            .transpose()
            .map_err(error)?;
        let route = format!("Dialog/{name}");
        let mut dependencies = Vec::new();
        let mut payloads = Vec::new();
        let mut notes = Vec::new();
        let mut budget = READ_LIMIT * 2 - bytes.len() - vanilla.as_ref().map_or(0, Vec::len);
        for (index, layer) in self
            .layers
            .iter()
            .take(self.layers.len().saturating_sub(1))
            .enumerate()
        {
            match layer.read(&route, budget.min(READ_LIMIT)) {
                Ok(Some(bytes)) => {
                    budget -= bytes.len();
                    dependencies.push(DependencyHeader {
                        source_id: format!("dependency/{index}/{route}"),
                        label: layer.label.clone(),
                        length: bytes.len(),
                    });
                    payloads.push(bytes);
                }
                Ok(None) => {}
                Err(err) => notes.push(format!("{} · Cannot read {name} · {err}", layer.label)),
            }
        }
        let mut resource_digest = Sha256::new();
        resource_digest.update(
            serde_json::to_vec(&(&base, &dependencies, &notes)).map_err(|err| err.to_string())?,
        );
        for payload in vanilla.iter().chain(payloads.iter()) {
            resource_digest.update((payload.len() as u64).to_le_bytes());
            resource_digest.update(payload);
        }
        let header = LanguageHeader {
            source_id: format!("mod/Dialog/{name}"),
            vanilla_id: format!("vanilla/Dialog/{}", base.map_or(name, String::as_str)),
            revision: revision(&bytes),
            resource_revision: format!("{:x}", resource_digest.finalize()),
            length: bytes.len(),
            vanilla_length: vanilla.as_ref().map(Vec::len),
            dependencies,
            resource_notes: notes,
        };
        let header = serde_json::to_vec(&header).map_err(|err| err.to_string())?;
        let mut frame = Vec::with_capacity(
            4 + header.len()
                + bytes.len()
                + vanilla.as_ref().map_or(0, Vec::len)
                + payloads.iter().map(Vec::len).sum::<usize>(),
        );
        frame.extend((header.len() as u32).to_le_bytes());
        frame.extend(header);
        frame.extend(bytes);
        if let Some(vanilla) = vanilla {
            frame.extend(vanilla);
        }
        for payload in payloads {
            frame.extend(payload);
        }
        Ok(frame)
    }

    pub fn asset(&self, encoded: &str) -> Result<Option<Vec<u8>>> {
        let decoded = percent_encoding::percent_decode_str(encoded)
            .decode_utf8()
            .map_err(|err| err.to_string())?;
        let Some(route) = decoded.strip_prefix('/').filter(|route| safe_route(route)) else {
            return Ok(None);
        };
        let paths = &self.info.paths;
        let (root, route) = if let Some(layer) = route.strip_prefix("layers/") {
            let Some((number, layer)) = layer.split_once('/') else {
                return Ok(None);
            };
            let Some(pack) = number
                .parse::<usize>()
                .ok()
                .and_then(|i| self.layers.get(i))
            else {
                return Ok(None);
            };
            let asset = if layer.eq_ignore_ascii_case("portraits.xml") {
                "Graphics/Portraits.xml".into()
            } else if let Some(name) = layer.strip_prefix("portrait-definitions/") {
                if !name.to_lowercase().starts_with("graphics/")
                    || name.matches('/').count() < 2
                    || !name.to_lowercase().ends_with("/portraits.xml")
                {
                    return Ok(None);
                }
                name.into()
            } else if let Some(name) = layer.strip_prefix("fonts/") {
                if !has_extension(name, &["fnt"]) {
                    return Ok(None);
                }
                format!("Dialog/{name}")
            } else if let Some(name) = layer.strip_prefix("gui/") {
                if name.contains('/') || !has_extension(name, &["png"]) {
                    return Ok(None);
                }
                format!("Graphics/Atlases/Gui/{name}")
            } else if let Some(name) = layer.strip_prefix("portraits/") {
                format!("Graphics/Atlases/Portraits/{name}")
            } else if let Some(name) = layer.strip_prefix("emoji/") {
                format!("Graphics/Atlases/Gui/emoji/{name}")
            } else {
                return Ok(None);
            };
            return pack.asset(&asset);
        } else if route == "portraits" {
            (&paths.content, "Graphics/Portraits.xml".into())
        } else if let Some(name) = route
            .strip_prefix("fonts/")
            .filter(|name| has_extension(name, &["fnt"]))
        {
            let Some(name) = self.fonts.get(&name.to_lowercase()) else {
                return Ok(None);
            };
            (&paths.content, format!("Dialog/{name}"))
        } else if let Some(name) = route
            .strip_prefix("font-textures/")
            .filter(|name| has_extension(name, &["png"]))
        {
            let virtual_path = format!("Dialog/{name}");
            let key = virtual_path.to_lowercase();
            if let Some(pack) = self
                .layers
                .iter()
                .rev()
                .find(|pack| pack.assets.contains_key(&key))
            {
                return pack.asset(&virtual_path);
            }
            let Some(name) = self.fonts.get(&name.to_lowercase()) else {
                return Ok(None);
            };
            (&paths.content, format!("Dialog/{name}"))
        } else if let Some(name) = route
            .strip_prefix("atlas/")
            .filter(|name| valid_atlas(name))
        {
            (&paths.content, format!("Graphics/Atlases/{name}"))
        } else {
            return Ok(None);
        };
        match read(root, &route, READ_LIMIT) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(error(err)),
        }
    }

    pub fn save(&self, filename: &str, expected: &str, bytes: &[u8]) -> Result<String> {
        if bytes.len() > SAVE_LIMIT {
            return Err("Invalid dialogue data.".into());
        }
        let name = self.language_name(filename)?;
        let root = &self.info.paths.editable;
        let route = format!("Dialog/{name}");
        let target = join_route(root, &route);
        let current = || -> Result<Vec<u8>> {
            if checked_file(root, &route).ok().as_ref() != Some(&target)
                || !target.symlink_metadata().is_ok_and(|meta| meta.is_file())
            {
                return Err(CONFLICT.into());
            }
            let data = read(root, &route, READ_LIMIT).map_err(error)?;
            if revision(&data) != expected {
                return Err(CONFLICT.into());
            }
            Ok(data)
        };
        let existing = current()?;
        if existing == bytes {
            return Ok(expected.into());
        }
        filesystem::replace_file(&target, bytes, || current().map(drop))?;
        Ok(revision(bytes))
    }
}

impl From<&Pack> for Layer {
    fn from(pack: &Pack) -> Self {
        let under = |prefix: &str| -> Vec<String> {
            pack.assets
                .iter()
                .filter(|(key, _)| key.starts_with(prefix))
                .map(|(_, path)| path[prefix.len()..].to_owned())
                .collect()
        };
        Self {
            label: pack.label.clone(),
            fonts: under("dialog/")
                .into_iter()
                .filter(|name| has_extension(name, &["fnt"]))
                .collect(),
            gui_textures: under("graphics/atlases/gui/")
                .into_iter()
                .filter(|name| !name.contains('/') && has_extension(name, &["png"]))
                .collect(),
            portraits: under("graphics/atlases/portraits/"),
            portrait_xml: pack.assets.contains_key("graphics/portraits.xml"),
            portrait_definitions: pack
                .assets
                .iter()
                .filter(|(key, _)| {
                    key.starts_with("graphics/")
                        && key.ends_with("/portraits.xml")
                        && key.matches('/').count() > 1
                })
                .map(|(_, name)| name.clone())
                .collect(),
            emojis: under("graphics/atlases/gui/emoji/"),
        }
    }
}

fn valid_atlas(name: &str) -> bool {
    name == "Gui.meta"
        || name == "Portraits.meta"
        || name
            .strip_prefix("Gui")
            .and_then(|rest| rest.strip_suffix(".data"))
            .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
        || name
            .strip_prefix("Portraits/")
            .and_then(|rest| rest.strip_suffix(".data"))
            .is_some_and(|path| {
                !path.is_empty()
                    && path
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_ /.-".contains(&b))
            })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Paths) {
        let folder = tempfile::tempdir().unwrap();
        let content = folder.path().join("Content");
        let editable = folder.path().join("Mod");
        fs::create_dir_all(content.join("Dialog/Fonts")).unwrap();
        fs::create_dir_all(content.join("Graphics/Atlases")).unwrap();
        fs::create_dir_all(editable.join("Dialog/Fonts")).unwrap();
        fs::write(content.join("Dialog/english.txt"), b"VANILLA=base").unwrap();
        fs::write(content.join("Graphics/Atlases/Gui.meta"), b"\x00\xff").unwrap();
        fs::write(editable.join("Dialog/Fonts/Custom Page.png"), []).unwrap();
        (
            folder,
            Paths {
                content,
                editable,
                extras: vec![],
            },
        )
    }

    #[test]
    fn original_dialogue_bytes_and_asset_states_survive_the_bridge_frame() {
        let (_folder, paths) = fixture();
        let raw = [
            0xff, 0xfe, b'A', 0, b'=', 0, 0x3d, 0xd8, 0, 0xde, 13, 0, 10, 0,
        ];
        fs::write(paths.editable.join("Dialog/English.txt"), raw).unwrap();
        let project = Project::open(paths).unwrap();
        let frame = project.language("ENGLISH.txt").unwrap();
        let header_end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: serde_json::Value = serde_json::from_slice(&frame[4..header_end]).unwrap();
        assert_eq!(header["revision"], revision(&raw));
        assert_eq!(header["sourceId"], "mod/Dialog/English.txt");
        assert_eq!(&frame[header_end..header_end + raw.len()], raw);
        assert_eq!(&frame[header_end + raw.len()..], b"VANILLA=base");
        assert_eq!(
            project.asset("/atlas/Gui.meta").unwrap(),
            Some(vec![0, 255])
        );
        assert_eq!(
            project
                .asset("/font-textures/Fonts/Custom%20Page.png")
                .unwrap(),
            Some(vec![])
        );
        assert_eq!(project.asset("/atlas/Gui2.data").unwrap(), None);
        assert_eq!(project.asset("/fonts/%2e%2e/English.txt").unwrap(), None);
    }

    #[test]
    fn writes_preserve_noop_and_reject_external_conflicts() {
        let (_folder, paths) = fixture();
        let target = paths.editable.join("Dialog/English.txt");
        let original = b"\xef\xbb\xbfKEY=original\r\n";
        let edited = b"\xef\xbb\xbfKEY=edited\r\n";
        fs::write(&target, original).unwrap();
        let project = Project::open(paths).unwrap();
        assert_eq!(
            project
                .save("English.txt", &revision(original), original)
                .unwrap(),
            revision(original)
        );
        assert_eq!(
            project
                .save("English.txt", &revision(original), edited)
                .unwrap(),
            revision(edited)
        );
        fs::write(&target, b"external").unwrap();
        assert_eq!(
            project
                .save("English.txt", &revision(edited), original)
                .unwrap_err(),
            CONFLICT
        );
        assert_eq!(fs::read(target).unwrap(), b"external");
        assert!(project
            .save("../English.txt", &revision(edited), original)
            .is_err());
    }

    #[test]
    fn indexes_fonts_inside_directories_named_atlases() {
        let (_root, paths) = fixture();
        let folder = paths.content.join("Dialog").join("Fonts").join("Atlases");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("custom.fnt"), b"nested font").unwrap();
        fs::write(
            paths.editable.join("Dialog").join("English.txt"),
            b"TEST=dialogue",
        )
        .unwrap();
        let project = Project::open(paths).unwrap();
        assert_eq!(
            project
                .asset("/fonts/Fonts/Atlases/custom.fnt")
                .unwrap()
                .unwrap(),
            b"nested font"
        );
    }

    #[test]
    fn font_generation_snapshot_rejects_external_resource_changes() {
        let (_root, paths) = fixture();
        let authored = paths.editable.join("Dialog/English.txt");
        let vanilla = paths.content.join("Dialog/english.txt");
        let descriptor = paths.content.join("Dialog/Fonts/fixture.fnt");
        fs::write(&authored, b"KEY=dialogue").unwrap();
        fs::write(&descriptor, b"original font").unwrap();
        let project = Project::open(paths).unwrap();
        let frame = project.language("English.txt").unwrap();
        let end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: serde_json::Value = serde_json::from_slice(&frame[4..end]).unwrap();
        let language = Some((
            "English.txt",
            header["revision"].as_str().unwrap(),
            header["resourceRevision"].as_str().unwrap(),
        ));
        let assets = [FontAssetStamp {
            route: "/fonts/Fonts/fixture.fnt".into(),
            digest: Some(revision(b"original font")),
        }];
        let verify = || project.verify_font_snapshot(&assets, language, &[], || false);
        verify().unwrap();
        assert!(project.has_font_path("Dialog/Fonts/FIXTURE.fnt"));

        fs::write(&descriptor, b"different font").unwrap();
        assert!(verify().is_err());
        fs::write(&descriptor, b"original font").unwrap();

        fs::write(&vanilla, b"VANILLA=updated").unwrap();
        assert!(verify().is_err());
        fs::write(&vanilla, b"VANILLA=base").unwrap();

        fs::write(&authored, b"KEY=changed!").unwrap();
        assert!(verify().is_err());
        fs::write(&authored, b"KEY=dialogue").unwrap();

        fs::write(descriptor.with_file_name("new.fnt"), b"new font").unwrap();
        assert!(verify().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirecting_an_authorized_extra_on_reopen() {
        use std::os::unix::fs::symlink;

        let (_folder, mut paths) = fixture();
        paths.content = paths.content.canonicalize().unwrap();
        paths.editable = paths.editable.canonicalize().unwrap();
        let parent = paths.editable.parent().unwrap();
        let extra = parent.join("Extra");
        let replacement = parent.join("Replacement");
        fs::create_dir(&extra).unwrap();
        fs::create_dir(&replacement).unwrap();
        fs::write(paths.editable.join("Dialog/English.txt"), b"TEST=dialogue").unwrap();
        paths.extras.push(extra.clone());
        assert!(Project::open_selected(paths.clone()).is_ok());
        fs::remove_dir(&extra).unwrap();
        symlink(replacement, extra).unwrap();
        assert!(Project::open_selected(paths)
            .err()
            .unwrap()
            .contains("redirected"));
    }

    #[cfg(unix)]
    #[test]
    fn revalidates_paths_after_indexing() {
        use std::os::unix::fs::symlink;
        let (_folder, paths) = fixture();
        let target = paths.editable.join("Dialog/English.txt");
        fs::write(&target, b"own dialogue").unwrap();
        let outside = paths.content.join("Dialog/english.txt");
        let project = Project::open(paths).unwrap();
        fs::remove_file(&target).unwrap();
        symlink(&outside, target).unwrap();
        assert!(project.language("English.txt").is_err());
        assert!(project
            .save("English.txt", &revision(b"VANILLA=base"), b"modified")
            .is_err());
        assert_eq!(fs::read(outside).unwrap(), b"VANILLA=base");
    }
}

#[cfg(test)]
#[test]
#[ignore = "invoked by tests/resource-parity.mjs with local game fixtures"]
fn oracle_snapshot() {
    use serde_json::{json, Value};
    use std::time::Instant;

    let input: Value =
        serde_json::from_str(&std::env::var("CELESTE_PARITY_REQUEST").unwrap()).unwrap();
    let paths: Paths = serde_json::from_value(input["paths"].clone()).unwrap();
    let mut open_ms = Vec::new();
    let mut discovery_ms = Vec::new();
    let runs = input["runs"].as_u64().unwrap();
    let mut project = None;
    for _ in 0..runs {
        let start = Instant::now();
        project = Some(Project::open(paths.clone()).unwrap());
        open_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        let current = project.as_ref().unwrap();
        let start = Instant::now();
        packs::discover(
            &current.info.paths.content,
            &current.info.paths.editable,
            &paths.extras,
        )
        .unwrap();
        discovery_ms.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    let project = project.unwrap();
    let assets: Vec<_> = input["routes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|route| {
            project
                .asset(route.as_str().unwrap())
                .unwrap()
                .map(|bytes| revision(&bytes))
        })
        .collect();
    let languages: Vec<_> = input["languages"].as_array().unwrap().iter().map(|filename| {
        let frame = project.language(filename.as_str().unwrap()).unwrap();
        let mut cursor = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&frame[4..cursor]).unwrap();
        let mut digest = |length: &Value| length.as_u64().map(|len| {
            let start = cursor;
            cursor += len as usize;
            revision(&frame[start..cursor])
        });
        let bytes = digest(&header["length"]);
        let vanilla = digest(&header["vanillaLength"]);
        let dependencies: Vec<_> = header["dependencies"].as_array().unwrap().iter().map(|dep| {
            json!({"sourceId": dep["sourceId"], "label": dep["label"], "digest": digest(&dep["length"])})
        }).collect();
        assert_eq!(cursor, frame.len());
        json!({"sourceId": header["sourceId"], "vanillaId": header["vanillaId"], "digest": bytes,
            "vanillaDigest": vanilla, "dependencies": dependencies, "notes": header["resourceNotes"]})
    }).collect();
    println!(
        "ORACLE {}",
        json!({"info": project.info, "assets": assets, "languages": languages,
        "openMs": open_ms, "discoveryMs": discovery_ms})
    );
}
