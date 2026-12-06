mod descriptor;

use crate::{
    filesystem,
    project::{safe_route, Project, READ_LIMIT},
};
use celeste_dialog_tauri::fontgen::StagedBitmap;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
const CHANGED: &str = "Font resources changed after review. Generate again.";
const PAGE_COLLISION: &str = "A generated atlas page conflicts with an existing resource.";
const UNSAFE_PATH: &str = "The font destination contains a conflicting path or symlink.";

pub(crate) struct Plan {
    path: PathBuf,
    prior: Option<Vec<u8>>,
    descriptor: Vec<u8>,
    reuse: Vec<bool>,
}

fn io_message(error: io::Error) -> String {
    error.to_string()
}

fn exact_entry(parent: &Path, name: &str) -> Result<Option<PathBuf>> {
    let entries = match fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_message(error)),
    };
    let mut found = None;
    let key = name.to_lowercase();
    for entry in entries {
        let entry = entry.map_err(io_message)?;
        let filename = entry.file_name();
        if filename.to_string_lossy().to_lowercase() != key {
            continue;
        }
        if filename != name || found.is_some() {
            return Err(UNSAFE_PATH.into());
        }
        found = Some(entry.path());
    }
    Ok(found)
}

fn directory(root: &Path, route: &str, create: bool) -> Result<PathBuf> {
    if !safe_route(route) || root.canonicalize().map_err(io_message)? != root {
        return Err(UNSAFE_PATH.into());
    }
    let mut path = root.to_path_buf();
    for part in route.split('/') {
        if let Some(existing) = exact_entry(&path, part)? {
            if !existing.symlink_metadata().map_err(io_message)?.is_dir()
                || existing.canonicalize().map_err(io_message)? != existing
            {
                return Err(UNSAFE_PATH.into());
            }
            path = existing;
        } else {
            path.push(part);
            if create {
                filesystem::create_resource_directory(&path).map_err(io_message)?;
            }
        }
    }
    Ok(path)
}

fn read_if_present(parent: &Path, name: &str, limit: usize) -> Result<Option<Vec<u8>>> {
    let Some(path) = exact_entry(parent, name)? else {
        return Ok(None);
    };
    if !path.symlink_metadata().map_err(io_message)?.is_file() {
        return Err(UNSAFE_PATH.into());
    }
    let mut bytes = Vec::new();
    filesystem::open_file(&path)
        .map_err(io_message)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_message)?;
    if bytes.len() > limit {
        return Err("A font resource exceeds the size limit.".into());
    }
    Ok(Some(bytes))
}

impl Plan {
    pub(crate) fn extends_existing(&self) -> bool {
        self.prior.is_some()
    }

    pub(crate) fn prepare(
        project: &Project,
        bitmap: &StagedBitmap,
        standalone: bool,
    ) -> Result<Self> {
        let (route, name) = bitmap
            .virtual_path
            .rsplit_once('/')
            .filter(|_| safe_route(&bitmap.virtual_path))
            .ok_or("Invalid staged font path.")?;
        let root = &project.info.paths.editable;
        let destination = directory(root, route, false)?;
        let prior = read_if_present(&destination, name, READ_LIMIT)?;
        if standalone && (prior.is_some() || project.has_font_path(&bitmap.virtual_path)) {
            return Err("A mounted bitmap font already uses this name.".into());
        }
        let mut reuse = Vec::new();
        let gui = project
            .font_asset("/atlas/Gui.meta")?
            .map(|bytes| String::from_utf8_lossy(&bytes).to_ascii_lowercase());
        for page in &bitmap.pages {
            let file = format!("{route}/{}", page.name);
            let key = page
                .name
                .strip_suffix(".png")
                .filter(|_| !page.name.contains('/'))
                .ok_or("Invalid staged font path.")?;
            if project.font_page_conflicts(&file, &page.name)
                || gui.as_ref().is_some_and(|atlas| atlas.contains(key))
            {
                return Err(PAGE_COLLISION.into());
            }
            let matches = match read_if_present(&destination, &page.name, READ_LIMIT)? {
                None => false,
                Some(data) if data == page.png => true,
                Some(_) => return Err(PAGE_COLLISION.into()),
            };
            reuse.push(matches);
        }
        let staged = bitmap
            .descriptor
            .as_deref()
            .ok_or("Font stage is unavailable.")?;
        let descriptor = if let Some(old) = &prior {
            let old = std::str::from_utf8(old).map_err(|_| {
                "The existing bitmap font could not be safely merged. Export a ZIP instead."
            })?;
            descriptor::merge(old, staged)?
        } else {
            staged.as_bytes().to_vec()
        };
        if descriptor.len() > READ_LIMIT {
            return Err("A font resource exceeds the size limit.".into());
        }
        Ok(Self {
            path: destination.join(name),
            prior,
            descriptor,
            reuse,
        })
    }

    pub(crate) fn install(
        &self,
        project: &Project,
        bitmap: &StagedBitmap,
        recheck: impl Fn(&[String]) -> Result<()>,
    ) -> Result<()> {
        let (route, name) = bitmap
            .virtual_path
            .rsplit_once('/')
            .ok_or("Invalid staged font path.")?;
        let root = &project.info.paths.editable;
        recheck(&[])?;
        let destination = directory(root, route, true)?;
        if destination.join(name) != self.path {
            return Err(CHANGED.into());
        }
        let check_descriptor = || {
            if read_if_present(&destination, name, READ_LIMIT)? != self.prior {
                return Err(CHANGED.into());
            }
            Ok(())
        };
        check_descriptor()?;
        let mut published = Vec::new();
        let result = (|| {
            for (page, reuse) in bitmap.pages.iter().zip(&self.reuse) {
                if *reuse {
                    if read_if_present(&destination, &page.name, READ_LIMIT)?.as_deref()
                        != Some(&page.png)
                    {
                        return Err(PAGE_COLLISION.into());
                    }
                    continue;
                }
                let path = destination.join(&page.name);
                let file = filesystem::publish_new_file(&path, &page.png, || {
                    if exact_entry(&destination, &page.name)
                        .map_err(io::Error::other)?
                        .is_some()
                    {
                        return Err(io::Error::other(PAGE_COLLISION));
                    }
                    Ok(())
                })
                .map_err(io_message)?;
                published.push((page, path, file));
            }
            let new_pages: Vec<_> = published
                .iter()
                .map(|(page, _, _)| format!("{route}/{}", page.name).to_lowercase())
                .collect();
            let commit_check = || {
                recheck(&new_pages)?;
                for page in &bitmap.pages {
                    if read_if_present(&destination, &page.name, READ_LIMIT)?.as_deref()
                        != Some(&page.png)
                    {
                        return Err(PAGE_COLLISION.into());
                    }
                }
                check_descriptor()
            };
            if self.prior.is_some() {
                filesystem::replace_file(&self.path, &self.descriptor, commit_check)?;
            } else {
                filesystem::publish_new_file(&self.path, &self.descriptor, || {
                    commit_check().map_err(io::Error::other)
                })
                .map_err(io_message)?;
            }
            Ok(())
        })();
        if let Err(failure) = result {
            let mut unresolved = Vec::new();
            for (page, path, file) in published {
                match read_if_present(&destination, &page.name, READ_LIMIT) {
                    Ok(None) => {}
                    Ok(Some(bytes))
                        if bytes == page.png
                            && filesystem::remove_published_file(&path, &file).is_ok() => {}
                    _ => unresolved.push(page.name.as_str()),
                }
            }
            if !unresolved.is_empty() {
                return Err(format!(
                    "{failure} · New atlas pages may need cleanup: {}",
                    unresolved.join(", ")
                ));
            }
            return Err(failure);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Paths;
    use celeste_dialog_tauri::fontgen::BitmapPage;

    const ROUTE: &str = "Dialog/Fonts/test.fnt";
    const ORIGINAL: &str = "\u{feff}<?xml version=\"1.0\"?>\n<font><info face=\"Test &amp; Font\" size=\"64\"/>\
        <common lineHeight=\"65\" base=\"51\" scaleW=\"32\" scaleH=\"32\" pages=\"1\"/>\
        <pages><!--pre-existing--><page id=\"3\" file=\"old.png\"/></pages>\
        <chars count=\"1\"><char id=\"65\" page=\"3\" xadvance=\"27\"/></chars>\
        <kernings count=\"1\"><kerning first=\"65\" second=\"66\" amount=\"-2\"/></kernings></font>\n";

    fn fixture() -> (tempfile::TempDir, Project, PathBuf, StagedBitmap) {
        let temp = tempfile::tempdir().unwrap();
        let content = temp.path().join("Content");
        let editable = temp.path().join("Mod");
        fs::create_dir_all(content.join("Dialog")).unwrap();
        fs::create_dir_all(content.join("Graphics/Atlases")).unwrap();
        let font_dir = editable.join("Dialog/Fonts");
        fs::create_dir_all(&font_dir).unwrap();
        fs::write(editable.join("Dialog/English.txt"), "FIRST=A").unwrap();
        fs::write(font_dir.join("old.png"), b"old page").unwrap();
        fs::write(editable.join(ROUTE), ORIGINAL).unwrap();
        let project = Project::open(Paths {
            content,
            editable,
            extras: vec![],
        })
        .unwrap();
        let stage = StagedBitmap {
            virtual_path: ROUTE.into(),
            descriptor: Some("<font><info face=\"Test &amp; Font\" size=\"64\"/><common lineHeight=\"65\" base=\"51\" pages=\"2\"/>\
                <pages><page id=\"0\" file=\"new-0.png\"/><page id=\"1\" file=\"new-1.png\"/></pages>\
                <chars count=\"2\"><char id=\"66\" page=\"0\"/><char id=\"67\" page=\"1\"/></chars>\
                <kernings count=\"1\"><kerning first=\"66\" second=\"65\" amount=\"-1\"/></kernings></font>".into()),
            pages: vec![BitmapPage {name: "new-0.png".into(), png: b"first".to_vec()},
                BitmapPage {name: "new-1.png".into(), png: b"second".to_vec()}],
            generated: vec!['B', 'C'],
            already_covered: vec![],
            unsupported: vec![],
        };
        (temp, project, font_dir.canonicalize().unwrap(), stage)
    }

    #[test]
    fn merges_with_sparse_page_ids_and_preserves_glyphs_pages_and_kerning() {
        let (_temp, project, folder, stage) = fixture();
        let plan = Plan::prepare(&project, &stage, false).unwrap();
        assert!(plan.extends_existing());
        assert_eq!(
            fs::read_to_string(folder.join("test.fnt")).unwrap(),
            ORIGINAL
        );
        plan.install(&project, &stage, |_| Ok(())).unwrap();
        let installed = fs::read_to_string(folder.join("test.fnt")).unwrap();
        for preserved in [
            "\u{feff}<?xml version=\"1.0\"?>",
            "<!--pre-existing--><page id=\"3\" file=\"old.png\"/>",
            "<char id=\"65\" page=\"3\" xadvance=\"27\"/>",
            "<kerning first=\"65\" second=\"66\" amount=\"-2\"/>",
            "scaleW=\"32\" scaleH=\"32\" pages=\"3\"",
            "<char id=\"66\" page=\"4\"/>",
            "<char id=\"67\" page=\"5\"/>",
            "<kerning first=\"66\" second=\"65\" amount=\"-1\"/>",
        ] {
            assert!(
                installed.contains(preserved),
                "{preserved} missing in {installed}"
            );
        }
        assert_eq!(fs::read(folder.join("old.png")).unwrap(), b"old page");
        assert_eq!(fs::read(folder.join("new-1.png")).unwrap(), b"second");
    }

    #[test]
    fn removes_only_published_pages_on_failure_and_reuses_identical_orphans() {
        let (_temp, project, folder, stage) = fixture();
        let plan = Plan::prepare(&project, &stage, false).unwrap();
        fs::write(folder.join("new-1.png"), b"collision").unwrap();
        assert!(plan.install(&project, &stage, |_| Ok(())).is_err());
        assert!(!folder.join("new-0.png").exists());
        assert_eq!(fs::read(folder.join("new-1.png")).unwrap(), b"collision");
        assert_eq!(
            fs::read_to_string(folder.join("test.fnt")).unwrap(),
            ORIGINAL
        );
        assert_eq!(
            Plan::prepare(&project, &stage, false).err().unwrap(),
            PAGE_COLLISION
        );
        fs::write(folder.join("new-1.png"), b"second").unwrap();
        let retry = Plan::prepare(&project, &stage, false).unwrap();
        assert!(retry
            .install(&project, &stage, |pages| {
                if pages.is_empty() {
                    Ok(())
                } else {
                    Err("External change".into())
                }
            })
            .is_err());
        assert!(!folder.join("new-0.png").exists());
        assert_eq!(fs::read(folder.join("new-1.png")).unwrap(), b"second");
        retry.install(&project, &stage, |_| Ok(())).unwrap();
    }
}
