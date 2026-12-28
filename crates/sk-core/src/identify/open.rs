//! Opening and reading a file for [`super::identify`]: what may be opened, and how little is read.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Component, Path};

use sk_identify::SAMPLE;
use sk_protocol::identify::IdentifyState;

use super::{Ends, Found, Key};
use crate::volume::os_message;

pub(super) enum Read {
    /// The conclusion from the last time: nothing was read
    Known(Found),
    Fresh(Key, Ends, File),
}

/// Why not, and what the system said when that is all there is to say.
type No = (IdentifyState, String);

fn no(state: IdentifyState) -> No {
    (state, String::new())
}

/// An absolute path to something in a file system: not a device or a pipe (`\\.\…`), which even a
/// question about its attributes would open, and not the kernel's own files.
pub(super) fn plain(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    match path.components().next() {
        #[cfg(windows)]
        Some(Component::Prefix(p)) => {
            use std::path::Prefix;
            match p.kind() {
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => true,
                // `\\server\pipe\name`: a pipe on another computer
                Prefix::UNC(_, share) | Prefix::VerbatimUNC(_, share) => !["pipe", "mailslot"]
                    .iter()
                    .any(|n| share.eq_ignore_ascii_case(n)),
                Prefix::DeviceNS(_) | Prefix::Verbatim(_) => false,
            }
        }
        Some(Component::RootDir) => {
            !cfg!(target_os = "linux")
                || !["/proc", "/sys", "/dev"]
                    .iter()
                    .any(|d| path.starts_with(d))
        }
        _ => false,
    }
}

pub(super) fn read(path: &Path, known: impl FnOnce(&Key) -> Option<Found>) -> Result<Read, No> {
    if !plain(path) {
        return Err(no(IdentifyState::NotFile));
    }
    let path = &full(path);
    let meta = std::fs::symlink_metadata(path).map_err(failed)?;
    if !meta.is_file() {
        return Err(no(IdentifyState::NotFile));
    }
    if !crate::cloud::contents_here_on_disk(path) {
        return Err(no(IdentifyState::Online));
    }
    if meta.len() == 0 {
        return Err(no(IdentifyState::Empty));
    }
    let file = open(path).map_err(failed)?;
    // what was opened, not what stood there a moment ago
    let meta = file.metadata().map_err(failed)?;
    if !meta.is_file() {
        return Err(no(IdentifyState::NotFile));
    }
    let key = key(&file, &meta).map_err(failed)?;
    if let Some(found) = known(&key) {
        return Ok(Read::Known(found));
    }
    let size = meta.len();
    let head = read_at(&file, 0).map_err(failed)?;
    if head.is_empty() {
        return Err(no(IdentifyState::Empty));
    }
    let tail = match size.checked_sub(SAMPLE as u64) {
        None | Some(0) => None,
        Some(at) => Some(read_at(&file, at).map_err(failed)?),
    };
    // one that was cut short meanwhile has no end where it was: the head has to do
    let tail = tail.filter(|t| !t.is_empty());
    Ok(Read::Fresh(key, Ends { head, tail, size }, file))
}

/// A page for the details; what can't be read is not there.
pub(super) fn page(file: &File, at: u64, n: usize) -> Vec<u8> {
    let mut b = read_at(file, at).unwrap_or_default();
    b.truncate(n);
    b
}

/// Up to [`SAMPLE`] bytes from `at`; fewer at the end of the file.
fn read_at(file: &File, at: u64) -> io::Result<Vec<u8>> {
    let mut buf = vec![0u8; SAMPLE];
    let mut n = 0;
    while n < buf.len() {
        #[cfg(windows)]
        let got = std::os::windows::fs::FileExt::seek_read(file, &mut buf[n..], at + n as u64);
        #[cfg(unix)]
        let got = std::os::unix::fs::FileExt::read_at(file, &mut buf[n..], at + n as u64);
        match got {
            Ok(0) => break,
            Ok(m) => n += m,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            // Windows says the end of the file as an error in some file systems
            #[cfg(windows)]
            Err(e) if e.raw_os_error() == Some(38) => break,
            Err(e) => return Err(e),
        }
    }
    buf.truncate(n);
    Ok(buf)
}

fn failed(e: io::Error) -> No {
    let state = match e.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => IdentifyState::Missing,
        io::ErrorKind::PermissionDenied => IdentifyState::Denied,
        _ => match e.raw_os_error() {
            // a sharing or lock violation
            Some(32 | 33) if cfg!(windows) => IdentifyState::Busy,
            // ERROR_FILE_OFFLINE, and ERROR_CLOUD_FILE_…: the provider is not running, refuses, …
            Some(
                4350 | 358 | 362..=366 | 374 | 375 | 377..=383 | 386..=398 | 404 | 426 | 434 | 475,
            ) if cfg!(windows) => IdentifyState::Online,
            #[cfg(unix)]
            Some(libc::ELOOP) => IdentifyState::NotFile,
            _ => return (IdentifyState::Error, os_message(&e)),
        },
    };
    no(state)
}

// --------------------------------------------------------------------------- Windows

/// The `\\?\` form: long paths, and names Win32 would change (a dot or a space at the end) or take
/// for a device (`CON`).
#[cfg(windows)]
fn full(path: &Path) -> std::path::PathBuf {
    use std::path::Prefix;
    let Some(Component::Prefix(p)) = path.components().next() else {
        return path.to_owned();
    };
    let mut s = std::ffi::OsString::from(match p.kind() {
        Prefix::Disk(_) => r"\\?\",
        Prefix::UNC(..) => r"\\?\UNC",
        _ => return path.to_owned(),
    });
    // components: also turns `/` into `\`, which the form wants
    let clean: std::path::PathBuf = path.components().collect();
    if matches!(p.kind(), Prefix::UNC(..)) {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = clean.as_os_str().encode_wide().skip(1).collect();
        s.push(std::ffi::OsString::from_wide(&wide));
    } else {
        s.push(clean);
    }
    s.into()
}

#[cfg(windows)]
fn open(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;

    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_RANDOM_ACCESS, FILE_GENERIC_READ,
        FILE_WRITE_ATTRIBUTES, SetFileTime,
    };

    let with = |access: u32| {
        OpenOptions::new()
            .access_mode(access)
            // never fetch from a cloud or a tape; no reading ahead of the 4 KB
            .custom_flags(FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_RANDOM_ACCESS)
            .open(path)
    };
    if access_times_kept() {
        // Reading would change the time of last access, which the user may sort and filter by. All
        // ones: "nothing done through this handle changes it". That needs the right to change
        // attributes; without it the file is read all the same.
        if let Ok(file) = with(FILE_GENERIC_READ | FILE_WRITE_ATTRIBUTES) {
            let never = FILETIME {
                dwLowDateTime: u32::MAX,
                dwHighDateTime: u32::MAX,
            };
            // SAFETY: the file's own handle, a time that outlives the call, and two that are left out.
            unsafe {
                SetFileTime(
                    file.as_raw_handle(),
                    std::ptr::null(),
                    &never,
                    std::ptr::null(),
                )
            };
            return Ok(file);
        }
    }
    with(FILE_GENERIC_READ)
}

/// Whether NTFS notes the time of last access (`fsutil behavior query disablelastaccess`): then,
/// and only then, a read needs more rights than reading.
#[cfg(windows)]
fn access_times_kept() -> bool {
    static KEPT: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| {
        use windows_sys::Win32::System::Registry::{
            HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RegGetValueW,
        };
        let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain([0]).collect() };
        let key = wide(r"SYSTEM\CurrentControlSet\Control\FileSystem");
        let name = wide("NtfsDisableLastAccessUpdate");
        let (mut value, mut size) = (0u32, 4u32);
        // SAFETY: NUL-terminated names and a 4-byte buffer of the stated size.
        let r = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&raw mut value).cast(),
                &mut size,
            )
        };
        r != 0 || value & 1 == 0
    });
    *KEPT
}

#[cfg(windows)]
fn key(file: &File, meta: &std::fs::Metadata) -> io::Result<Key> {
    use std::os::windows::io::AsRawHandle;

    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx,
    };
    // SAFETY: a zeroed plain struct is a valid one.
    let mut id: FILE_ID_INFO = unsafe { std::mem::zeroed() };
    // SAFETY: the file's own handle and a buffer of the stated size.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(Key {
        volume: id.VolumeSerialNumber,
        file: u128::from_le_bytes(id.FileId.Identifier),
        size: meta.len(),
        changed: meta.modified().ok(),
    })
}

// --------------------------------------------------------------------------- Linux and macOS

#[cfg(unix)]
fn full(path: &Path) -> std::path::PathBuf {
    path.to_owned()
}

#[cfg(unix)]
fn open(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    // not a link put there meanwhile, and no waiting for the other end of a pipe
    let flags = libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
    let with = |flags| OpenOptions::new().read(true).custom_flags(flags).open(path);
    #[cfg(target_os = "linux")]
    let file = match with(flags | libc::O_NOATIME) {
        // only the owner may ask for it
        Err(e) if e.raw_os_error() == Some(libc::EPERM) => with(flags),
        r => r,
    }?;
    #[cfg(not(target_os = "linux"))]
    let file = with(flags)?;
    // no reading ahead of the 4 KB
    use std::os::fd::AsRawFd;
    #[cfg(target_os = "linux")]
    // SAFETY: the file's own descriptor.
    unsafe {
        libc::posix_fadvise(file.as_raw_fd(), 0, 0, libc::POSIX_FADV_RANDOM)
    };
    #[cfg(target_os = "macos")]
    // SAFETY: the file's own descriptor.
    unsafe {
        libc::fcntl(file.as_raw_fd(), libc::F_RDAHEAD, 0)
    };
    Ok(file)
}

#[cfg(unix)]
fn key(_: &File, meta: &std::fs::Metadata) -> io::Result<Key> {
    use std::os::unix::fs::MetadataExt;
    Ok(Key {
        volume: meta.dev(),
        file: u128::from(meta.ino()),
        size: meta.len(),
        changed: meta.modified().ok(),
    })
}
