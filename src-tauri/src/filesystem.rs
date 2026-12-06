use std::{fs::File, io, path::Path};

fn invalid_path() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Resource path changed or is not a regular file.",
    )
}

/// Open a canonical path as checked by the caller. Inspect the opened file as
/// well as the directory entries, so reads cannot follow a replaced symlink.
pub fn open_file(path: &Path) -> io::Result<File> {
    let file = open_canonical(path)?;
    if !file.metadata()?.is_file() {
        return Err(invalid_path());
    }
    Ok(file)
}

#[cfg(unix)]
fn open_canonical(path: &Path) -> io::Result<File> {
    use rustix::fs::{openat, Mode, OFlags};
    let directory = open_directory(path.parent().ok_or_else(invalid_path)?)?;
    let name = path.file_name().ok_or_else(invalid_path)?;
    // Opening a racing FIFO must not stall a resource worker.
    Ok(openat(
        &directory,
        name,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )?
    .into())
}

#[cfg(unix)]
fn open_directory(path: &Path) -> io::Result<std::os::fd::OwnedFd> {
    use rustix::fs::{open, openat, Mode, OFlags};
    use std::path::Component;

    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err(invalid_path());
    }
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::DIRECTORY;
    let mut directory = open("/", flags, Mode::empty())?;
    for part in components {
        let Component::Normal(name) = part else {
            return Err(invalid_path());
        };
        directory = openat(directory, name, flags, Mode::empty())?;
    }
    Ok(directory)
}

#[cfg(unix)]
pub fn create_resource_directory(path: &Path) -> io::Result<()> {
    use rustix::fs::{mkdirat, Mode};
    let parent = open_directory(path.parent().ok_or_else(invalid_path)?)?;
    mkdirat(
        &parent,
        path.file_name().ok_or_else(invalid_path)?,
        Mode::from_bits_truncate(0o755),
    )?;
    Ok(())
}

#[cfg(windows)]
pub fn create_resource_directory(path: &Path) -> io::Result<()> {
    let parent = path.parent().ok_or_else(invalid_path)?;
    if parent.canonicalize()? != parent {
        return Err(invalid_path());
    }
    std::fs::create_dir(path)
}

#[cfg(unix)]
pub fn publish_new_file(
    path: &Path,
    bytes: &[u8],
    check: impl FnOnce() -> io::Result<()>,
) -> io::Result<File> {
    use rustix::fs::{fstat, fsync, linkat, openat, unlinkat, AtFlags, Mode, OFlags};
    use std::io::Write;
    let parent = path.parent().ok_or_else(invalid_path)?;
    let name = path.file_name().ok_or_else(invalid_path)?;
    let directory = open_directory(parent)?;
    let temporary = format!(".celeste-dialog-{}.tmp", uuid::Uuid::new_v4());
    let mut file: File = openat(
        &directory,
        temporary.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::from_bits_truncate(0o644),
    )?
    .into();
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        check()?;
        let original = fstat(&directory)?;
        let current = fstat(open_directory(parent)?)?;
        if (original.st_dev, original.st_ino) != (current.st_dev, current.st_ino) {
            return Err(invalid_path());
        }
        linkat(
            &directory,
            temporary.as_str(),
            &directory,
            name,
            AtFlags::empty(),
        )?;
        Ok(())
    })();
    let _ = unlinkat(&directory, temporary.as_str(), AtFlags::empty());
    if result.is_ok() {
        let _ = fsync(&directory);
    }
    result.map(|()| file)
}

#[cfg(windows)]
pub fn publish_new_file(
    path: &Path,
    bytes: &[u8],
    check: impl FnOnce() -> io::Result<()>,
) -> io::Result<File> {
    use std::io::Write;
    let parent = path.parent().ok_or_else(invalid_path)?;
    if parent.canonicalize()? != parent {
        return Err(invalid_path());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    check()?;
    if parent.canonicalize()? != parent {
        return Err(invalid_path());
    }
    temporary
        .persist_noclobber(path)
        .map_err(|error| error.error)
}

#[cfg(unix)]
pub fn remove_published_file(path: &Path, published: &File) -> io::Result<()> {
    use rustix::fs::{fstat, statat, unlinkat, AtFlags};
    let directory = open_directory(path.parent().ok_or_else(invalid_path)?)?;
    let name = path.file_name().ok_or_else(invalid_path)?;
    let original = fstat(published)?;
    let current = match statat(&directory, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(rustix::io::Errno::NOENT) => return Ok(()),
        Err(failure) => return Err(failure.into()),
    };
    if (current.st_dev, current.st_ino) != (original.st_dev, original.st_ino) {
        return Err(invalid_path());
    }
    unlinkat(&directory, name, AtFlags::empty())?;
    Ok(())
}

#[cfg(windows)]
pub fn remove_published_file(path: &Path, published: &File) -> io::Result<()> {
    let current = match open_file(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if file_id(&current)? != file_id(published)? {
        return Err(invalid_path());
    }
    drop(current);
    std::fs::remove_file(path)
}

#[cfg(unix)]
pub fn replace_file(
    path: &Path,
    bytes: &[u8],
    recheck: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    use rustix::fs::{fstat, openat, renameat, unlinkat, AtFlags, Mode, OFlags};
    use std::io::Write;

    let parent = path.parent().unwrap();
    let name = path.file_name().unwrap();
    let directory = open_directory(parent).map_err(|err| err.to_string())?;
    let temporary = format!(".celeste-dialog-{}.tmp", uuid::Uuid::new_v4());
    let mut file: File = openat(
        &directory,
        temporary.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )
    .map_err(|err| err.to_string())?
    .into();

    let result = (|| {
        let permissions = open_file(path)
            .and_then(|file| file.metadata())
            .map_err(|err| err.to_string())?
            .permissions();
        file.write_all(bytes)
            .and_then(|_| file.set_permissions(permissions))
            .and_then(|_| file.sync_all())
            .map_err(|err| err.to_string())?;
        recheck()?;
        let same_directory = (|| -> io::Result<bool> {
            let before = fstat(&directory)?;
            let after = fstat(open_directory(parent)?)?;
            Ok((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino))
        })()
        .map_err(|err| err.to_string())?;
        if !same_directory {
            return Err(invalid_path().to_string());
        }
        renameat(&directory, temporary.as_str(), &directory, name).map_err(|err| err.to_string())
    })();
    if result.is_err() {
        let _ = unlinkat(&directory, temporary.as_str(), AtFlags::empty());
    }
    result
}

#[cfg(windows)]
pub fn replace_file(
    path: &Path,
    bytes: &[u8],
    recheck: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    use std::io::Write;

    let permissions = open_file(path)
        .and_then(|file| file.metadata())
        .map_err(|err| err.to_string())?
        .permissions();
    let mut temporary =
        tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|err| err.to_string())?;
    temporary
        .write_all(bytes)
        .and_then(|_| temporary.as_file().set_permissions(permissions))
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|err| err.to_string())?;
    recheck()?;
    temporary
        .persist(path)
        .map_err(|err| err.error.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn open_canonical(path: &Path) -> io::Result<File> {
    use std::{
        ffi::OsString,
        os::windows::{ffi::OsStringExt, io::AsRawHandle},
    };
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

    let file = File::open(path)?;
    // Resolve the opened handle, including junctions in ancestor components.
    let handle = file.as_raw_handle();
    let size = unsafe { GetFinalPathNameByHandleW(handle, std::ptr::null_mut(), 0, 0) };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut buffer = vec![0; size as usize];
    let length = unsafe { GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), size, 0) };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length >= size || Path::new(&OsString::from_wide(&buffer[..length as usize])) != path {
        return Err(invalid_path());
    }
    Ok(file)
}

#[cfg(windows)]
pub fn file_id(file: &File) -> io::Result<(u64, [u8; 16])> {
    use std::{mem, os::windows::io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
    };

    let mut info = mem::MaybeUninit::<FILE_ID_INFO>::uninit();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            info.as_mut_ptr().cast(),
            mem::size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    Ok((info.VolumeSerialNumber, info.FileId.Identifier))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn rejects_redirected_ancestors_and_does_not_publish_through_them() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let active = root.join("active");
        let moved = root.join("moved");
        let outside = root.join("outside");
        fs::create_dir(&active).unwrap();
        fs::create_dir(&outside).unwrap();
        let target = active.join("English.txt");
        fs::write(&target, b"active").unwrap();
        fs::write(outside.join("English.txt"), b"outside").unwrap();

        let result = replace_file(&target, b"edited", || {
            fs::rename(&active, &moved).unwrap();
            symlink(&outside, &active).unwrap();
            assert!(open_file(&target).is_err());
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(outside.join("English.txt")).unwrap(), b"outside");
        assert_eq!(fs::read(moved.join("English.txt")).unwrap(), b"active");
        assert_eq!(fs::read_dir(moved).unwrap().count(), 1);
    }
}
