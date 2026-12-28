//! Where a drive's data is: this computer, a server, a cloud service (docs/places.md).
//!
//! The rules take what the system says about a drive (its device or source, file system, label) and
//! are the same on every platform, so they are tested everywhere; `volume.rs` collects the facts.
//! A drive is taken for one of this computer's unless something says that it is not: a virtual
//! disk, an encrypted container, a RAM disk or a file system of another driver (Btrfs, ZFS) must
//! never show as a network drive. A drive some program provides without telling where its data is
//! stays [`PlaceKind::Other`].

use sk_protocol::place::PlaceKind;

/// Where a drive's data is, and the service or protocol behind it ("Google Drive", "SMB"; "" when
/// it is not known, or a drive of this computer).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Place {
    pub kind: PlaceKind,
    pub service: String,
}

impl Place {
    pub fn local() -> Place {
        Place::default()
    }

    pub fn new(kind: PlaceKind, service: &str) -> Place {
        Place {
            kind,
            service: service.to_owned(),
        }
    }

    /// On a server: in the local network when its name or address says so.
    fn server(host: &str, service: &str) -> Place {
        Place::new(server_kind(host), service)
    }
}

/// [`PlaceKind::Lan`] when a server's name or address is one of a local network: a private address,
/// a name without a dot, or one of the endings home networks use. A name that says nothing of it
/// (a company's file server, one on the Internet) is [`PlaceKind::Network`].
pub fn server_kind(host: &str) -> PlaceKind {
    let host = host.trim().trim_matches(['[', ']']).trim_end_matches('.');
    let host = host.split('%').next().unwrap_or(host).to_ascii_lowercase();
    if host.is_empty() {
        return PlaceKind::Network;
    }
    let near = match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(a)) => a.is_private() || a.is_link_local() || a.is_loopback(),
        Ok(std::net::IpAddr::V6(a)) => {
            let first = a.segments()[0];
            a.is_loopback() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
        }
        Err(_) => {
            const HOME: &[&str] = &[
                ".local",
                ".lan",
                ".home",
                ".home.arpa",
                ".internal",
                ".intranet",
                ".localdomain",
                ".fritz.box",
            ];
            !host.contains(['.', ':']) || HOME.iter().any(|end| host.ends_with(end))
        }
    };
    if near {
        PlaceKind::Lan
    } else {
        PlaceKind::Network
    }
}

/// This computer itself: a "server" that is a program here.
fn is_loopback(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']).to_ascii_lowercase();
    h == "localhost" || h == "fuse-t" || h.starts_with("127.") || h == "::1"
}

/// The server a mount's source names: `nas:/export`, `//lenny@nas/media`, `lenny@nas:/home`,
/// `https://dav.example.com/x`, `10.0.0.2@tcp:/scratch` (Lustre), `curlftpfs#ftp://nas/`. "" when
/// it names none.
pub fn host_of(source: &str) -> &str {
    let s = source.split_once('#').map_or(source, |(_, rest)| rest);
    let s = match s.split_once("://") {
        Some((_, rest)) => rest,
        None => match s.strip_prefix("//").or_else(|| s.strip_prefix("\\\\")) {
            Some(rest) => rest,
            None if s.contains(':') => s,
            None => return "",
        },
    };
    let s = s.split(['/', '\\', ',']).next().unwrap_or("");
    // the user before the server, unless this is Lustre's `server@network`
    let s = match s.rsplit_once('@') {
        Some((server, net)) if net.starts_with("tcp") || net.starts_with("o2ib") => server,
        Some((_, server)) => server,
        None => s,
    };
    if let Some(v6) = s.strip_prefix('[') {
        return v6.split(']').next().unwrap_or(v6);
    }
    // more than one colon without brackets: an IPv6 address and the colon before the path
    if s.matches(':').count() > 1 {
        return s.trim_end_matches(':');
    }
    s.split(':').next().unwrap_or(s)
}

/// A mount's source as it is shown: without the user's name and password in it.
pub fn without_user(source: &str) -> String {
    let start = match source.find("://") {
        Some(i) => i + 3,
        None if source.starts_with("//") => 2,
        None => 0,
    };
    let end = source[start..]
        .find('/')
        .map_or(source.len(), |i| start + i);
    let Some(at) = source[start..end].rfind('@') else {
        return source.to_owned();
    };
    let after = &source[start + at + 1..end];
    if after.starts_with("tcp") || after.starts_with("o2ib") {
        return source.to_owned(); // Lustre: server@network
    }
    format!("{}{}", &source[..start], &source[start + at + 1..])
}

// --------------------------------------------------------------------------- Windows

/// What Windows says of a drive.
#[derive(Clone, Copy, Debug, Default)]
pub struct WinDrive<'a> {
    /// `GetDriveType` says DRIVE_REMOTE
    pub remote: bool,
    /// The device behind the drive letter (`QueryDosDevice`), `\Device\HarddiskVolume3`; "" when
    /// it could not be asked
    pub device: &'a str,
    pub fs: &'a str,
    pub label: &'a str,
    /// `\\server\share` of a network drive
    pub unc: &'a str,
}

/// Devices of disks this computer has, or that a file on one of its disks holds.
const WIN_LOCAL_DEVICES: &[&str] = &[
    r"\device\harddisk", // HarddiskVolume3, HarddiskDmVolumes\…: also VHDX, Storage Spaces, USB
    r"\device\btrfs",    // WinBtrfs
    r"\device\veracrypt",
    r"\device\truecrypt",
    r"\device\imdisk",
    r"\device\ramdisk",
    r"\device\cdrom",
    r"\device\isocdrom",
    r"\device\floppy",
];

/// Devices of drives a program provides: Dokan and WinFsp both make `\Device\Volume{…}`, which no
/// disk has (a disk's is HarddiskVolumeN; `Volume{…}` is only its link's name).
const WIN_PROGRAM_DEVICES: &[&str] = &[
    r"\device\volume{",
    r"\device\dokan",
    r"\device\winfsp",
    r"\device\googledrive",
    r"\device\drivefs",
];

pub fn windows_place(d: &WinDrive<'_>) -> Place {
    let device = d.device.to_ascii_lowercase();
    let fs = d.fs.to_ascii_lowercase();
    let starts = |list: &[&str]| list.iter().any(|p| device.starts_with(p));
    if d.remote {
        return windows_remote(&device, &fs, d.unc);
    }
    if starts(WIN_LOCAL_DEVICES) {
        return Place::local(); // whatever its label says
    }
    if d.label.starts_with("Google Drive") {
        return Place::new(PlaceKind::Cloud, "Google Drive");
    }
    if !starts(WIN_PROGRAM_DEVICES) && !fs.starts_with("fuse") && fs != "dokan" {
        return Place::local();
    }
    if fs == "zfs" {
        return Place::local(); // OpenZFS on Windows names its devices the same way
    }
    program_drive(&fs, d.label)
}

/// A drive some program provides: what its file system's name says of it.
fn program_drive(fs: &str, label: &str) -> Place {
    if LOCAL_VAULTS.iter().any(|v| fs.contains(v)) {
        return Place::local();
    }
    if fs.contains("rclone") {
        return Place::new(PlaceKind::Cloud, "rclone");
    }
    if fs.contains("sshfs") {
        return Place::new(PlaceKind::Network, "SSHFS");
    }
    if label.starts_with("pCloud") {
        return Place::new(PlaceKind::Cloud, "pCloud");
    }
    if label.starts_with("RaiDrive") {
        return Place::new(PlaceKind::Cloud, "RaiDrive");
    }
    Place::new(PlaceKind::Other, "")
}

/// Encrypted folders shown as a drive: what they hold is on this computer.
const LOCAL_VAULTS: &[&str] = &[
    "gocryptfs",
    "cppcryptfs",
    "encfs",
    "cryfs",
    "securefs",
    "ecryptfs",
];

fn windows_remote(device: &str, fs: &str, unc: &str) -> Place {
    let host = host_of(unc);
    let server = host.to_ascii_lowercase();
    // `server@SSL`, `server@8080`: the WebDAV client's way to write a scheme and a port
    let bare = unc
        .trim_start_matches('\\')
        .split(['\\', '@'])
        .next()
        .unwrap_or("");
    if server == "wsl$" || server == "wsl.localhost" || device.contains("p9rdr") {
        return Place::new(PlaceKind::Local, "WSL");
    }
    if ["vmware-host", "vboxsvr", "vboxsrv", "psf"].contains(&server.as_str())
        || device.contains("prl_fs")
    {
        return Place::new(PlaceKind::Host, "");
    }
    if server == "tsclient" {
        return Place::new(PlaceKind::Network, "RDP");
    }
    if server.starts_with("raidrive") {
        return Place::new(PlaceKind::Cloud, "RaiDrive");
    }
    if server.starts_with("sshfs") {
        return Place::new(PlaceKind::Network, "SSHFS");
    }
    if device.contains("winfsp") || device.contains("dokan") || fs.starts_with("fuse") {
        return program_drive(fs, "");
    }
    let lower = unc.to_ascii_lowercase();
    if device.contains("webdav") || lower.contains("@ssl") || lower.contains("davwwwroot") {
        return Place::server(bare, "WebDAV");
    }
    if fs == "nfs" || device.contains("nfsrdr") {
        return Place::server(host, "NFS");
    }
    let smb = device.contains("lanman");
    Place::server(host, if smb { "SMB" } else { "" })
}

// --------------------------------------------------------------------------- Linux

/// FUSE file systems over data that is on this computer: other disks' file systems, several folders
/// as one, encrypted folders, archives, images.
const LOCAL_FUSE: &[&str] = &[
    "ntfs",
    "ntfs-3g",
    "exfat",
    "exfat-fuse",
    "ext2",
    "ext2fs",
    "ext4",
    "fuse2fs",
    "apfs",
    "apfs-fuse",
    "hfsfuse",
    "zfs",
    "zfs-fuse",
    "mergerfs",
    "mhddfs",
    "shfs", // Unraid's /mnt/user
    "unionfs",
    "unionfs-fuse",
    "overlayfs",
    "fuse-overlayfs",
    "bindfs",
    "gocryptfs",
    "cppcryptfs",
    "encfs",
    "cryfs",
    "securefs",
    "ecryptfs",
    "veracrypt",
    "dislocker",
    "squashfuse",
    "squashfuse_ll",
    "snapfuse",
    "erofsfuse",
    "archivemount",
    "fuse-archive",
    "ratarmount",
    "fuseiso",
    "vdfuse",
    "lxcfs",
    "portal",
];

/// Cloud drives and online storage over FUSE.
const CLOUD_FUSE: &[(&str, &str)] = &[
    ("rclone", "rclone"),
    ("rclonefs", "rclone"),
    ("onedriver", "OneDrive"),
    ("onedrive", "OneDrive"),
    ("google-drive-ocamlfuse", "Google Drive"),
    ("gdfuse", "Google Drive"),
    ("dbxfs", "Dropbox"),
    ("dropbox", "Dropbox"),
    ("pcloud.fs", "pCloud"),
    ("pcloud", "pCloud"),
    ("mega-fuse", "MEGA"),
    ("megafs", "MEGA"),
    ("raidrive", "RaiDrive"),
    ("s3fs", "S3"),
    ("goofys", "S3"),
    ("geesefs", "S3"),
    ("mount-s3", "S3"),
    ("mountpoint-s3", "S3"),
    ("gcsfuse", "Google Cloud Storage"),
    ("blobfuse", "Azure Blob"),
    ("blobfuse2", "Azure Blob"),
];

/// Network file systems over FUSE.
const NET_FUSE: &[(&str, &str)] = &[
    ("sshfs", "SSHFS"),
    ("davfs", "WebDAV"),
    ("davfs2", "WebDAV"),
    ("curlftpfs", "FTP"),
    ("ftpfs", "FTP"),
    ("afpfs", "AFP"),
    ("glusterfs", "GlusterFS"),
    ("ceph", "Ceph"),
    ("ceph-fuse", "Ceph"),
    ("seaweedfs", "SeaweedFS"),
    ("mfs", "MooseFS"),
    ("moosefs", "MooseFS"),
    ("lizardfs", "LizardFS"),
];

/// Network file systems of the kernel.
const NET_KERNEL: &[(&str, &str)] = &[
    ("nfs", "NFS"),
    ("nfs4", "NFS"),
    ("cifs", "SMB"),
    ("smb3", "SMB"),
    ("smbfs", "SMB"),
    ("ncpfs", "NCP"),
    ("afpfs", "AFP"),
    ("davfs", "WebDAV"),
    ("webdav", "WebDAV"),
    ("ftp", "FTP"),
    ("ceph", "Ceph"),
    ("glusterfs", "GlusterFS"),
    ("lustre", "Lustre"),
    ("beegfs", "BeeGFS"),
    ("beegfs_nodev", "BeeGFS"),
    ("gpfs", "GPFS"),
    ("pvfs2", "OrangeFS"),
    ("afs", "AFS"),
    ("openafs", "AFS"),
    ("coda", "Coda"),
];

/// Folders the computer a virtual machine (or a container) runs on shares with it.
const HOST_SHARES: &[&str] = &[
    "vboxsf",
    "vmhgfs",
    "fuse.vmhgfs-fuse",
    "virtiofs",
    "applevirtiofs",
    "prl_fs",
    "fuse.prl_fsd",
    "fakeowner",
    "grpcfuse",
    "fuse.grpcfuse",
];

fn listed(list: &[(&str, &'static str)], name: &str) -> Option<&'static str> {
    list.iter().find(|(n, _)| *n == name).map(|(_, s)| *s)
}

/// A mount on Linux. `windows_drive`: a Windows drive seen from WSL (its data is on this computer).
pub fn linux_place(fs_type: &str, source: &str, windows_drive: bool) -> Place {
    if windows_drive {
        return Place::local();
    }
    let fs = fs_type.to_ascii_lowercase();
    if HOST_SHARES.contains(&fs.as_str()) {
        return Place::new(PlaceKind::Host, "");
    }
    if let Some(service) = listed(NET_KERNEL, &fs) {
        return served(source, service);
    }
    if fs == "9p" {
        // a virtual machine's shared folder has a name of its own as the source, a server an address
        let host = host_of(source);
        let host = if host.is_empty() { source } else { host };
        return match host.parse::<std::net::IpAddr>() {
            Ok(_) => Place::server(host, "9P"),
            Err(_) => Place::new(PlaceKind::Host, ""),
        };
    }
    if fs == "fuseblk" {
        return Place::local(); // over a disk: ntfs-3g, exfat
    }
    let name = match fs.strip_prefix("fuse.") {
        Some(name) => name,
        None if fs == "fuse" => "",
        None => return Place::local(),
    };
    if LOCAL_FUSE.contains(&name) || name.contains("appimage") || source.starts_with("/dev/") {
        return Place::local();
    }
    if let Some(service) = listed(CLOUD_FUSE, name) {
        return Place::new(PlaceKind::Cloud, service);
    }
    if name == "juicefs" {
        return Place::new(PlaceKind::Network, "JuiceFS"); // its source is the volume's name
    }
    if let Some(service) = listed(NET_FUSE, name) {
        return served(source, service);
    }
    if name == "smbnetfs" {
        return Place::new(PlaceKind::Lan, "SMB"); // it lists the local network
    }
    // davfs2 says "fuse" and gives the address as the source
    if name.is_empty() && (source.starts_with("https://") || source.starts_with("http://")) {
        return served(source, "WebDAV");
    }
    Place::new(PlaceKind::Other, "")
}

/// A network mount by its source: a "server" that is this computer is a program here.
fn served(source: &str, service: &str) -> Place {
    let host = host_of(source);
    if is_loopback(host) {
        return Place::new(PlaceKind::Other, "");
    }
    Place::server(host, service)
}

/// Whether the system treats this file system as a network one (its changes are not all heard of,
/// it has no disk): the [`linux_place`] kinds on a server or in the cloud, and the protocols that
/// also serve this computer (WSL's drives and shared folders over 9P, GVfs).
pub fn linux_remote(fs_type: &str, place: &Place) -> bool {
    matches!(
        place.kind,
        PlaceKind::Lan | PlaceKind::Network | PlaceKind::Cloud
    ) || matches!(fs_type, "9p" | "nfs" | "nfs4" | "fuse.gvfsd-fuse")
}

/// A folder GVfs (GNOME's Files) mounts below `…/gvfs/`, by its name there:
/// `smb-share:server=nas,share=media`, `google-drive:host=gmail.com,user=…`. None: not such a
/// folder, or a kind it says nothing of.
pub fn gvfs_place(path: &str) -> Option<Place> {
    let name = path.split_once("/gvfs/")?.1.split('/').next()?;
    let (scheme, args) = name.split_once(':')?;
    let host = args
        .split(',')
        .find_map(|a| {
            a.strip_prefix("server=")
                .or_else(|| a.strip_prefix("host="))
        })
        .unwrap_or("");
    Some(match scheme {
        "smb-share" => Place::server(host, "SMB"),
        "sftp" => Place::server(host, "SFTP"),
        "ftp" | "ftps" => Place::server(host, "FTP"),
        "nfs" => Place::server(host, "NFS"),
        "afp-volume" => Place::server(host, "AFP"),
        "dav" | "davs" => Place::server(host, "WebDAV"),
        "google-drive" => Place::new(PlaceKind::Cloud, "Google Drive"),
        "onedrive" => Place::new(PlaceKind::Cloud, "OneDrive"),
        _ => return None,
    })
}

// --------------------------------------------------------------------------- macOS

/// A mount on macOS. `local`: the system says it is (MNT_LOCAL).
pub fn darwin_place(fs_type: &str, source: &str, local: bool) -> Place {
    let fs = fs_type.to_ascii_lowercase();
    if HOST_SHARES.contains(&fs.as_str()) {
        return Place::new(PlaceKind::Host, "");
    }
    if let Some(service) = listed(NET_KERNEL, &fs) {
        return served(source, service);
    }
    let fuse = fs.starts_with("macfuse") || fs.starts_with("osxfuse") || fs == "fusefs";
    if fs == "dfsfuse_dfs" {
        return Place::new(PlaceKind::Cloud, "Google Drive"); // Drive for desktop before File Provider
    }
    if !fuse {
        return if local {
            Place::local()
        } else {
            Place::new(PlaceKind::Other, "")
        };
    }
    let s = source.to_ascii_lowercase();
    if s.starts_with("/dev/") || LOCAL_VAULTS.iter().any(|v| s.contains(v)) {
        return Place::local(); // ntfs-3g and others over a disk, encrypted folders
    }
    if s.contains("rclone") {
        return Place::new(PlaceKind::Cloud, "rclone");
    }
    // sshfs: lenny@nas:/home
    if s.contains("sshfs") || (s.contains('@') && s.contains(":/")) {
        return Place::server(host_of(source), "SSHFS");
    }
    Place::new(PlaceKind::Other, "")
}

#[cfg(test)]
mod tests {
    use super::*;
    use PlaceKind::*;

    #[track_caller]
    fn is(p: Place, kind: PlaceKind, service: &str) {
        assert_eq!((p.kind, p.service.as_str()), (kind, service));
    }

    // ------------------------------------------------------------- Windows

    fn disk(device: &str, fs: &str, label: &str) -> Place {
        windows_place(&WinDrive {
            device,
            fs,
            label,
            ..WinDrive::default()
        })
    }

    fn share(device: &str, fs: &str, unc: &str) -> Place {
        windows_place(&WinDrive {
            remote: true,
            device,
            fs,
            unc,
            ..WinDrive::default()
        })
    }

    #[test]
    fn windows_disks_of_this_computer_are_local() {
        for (device, fs, label) in [
            (r"\Device\HarddiskVolume3", "NTFS", "System"),
            (r"\Device\HarddiskVolume15", "ReFS", "Work"), // a virtual disk (VHDX), a Dev Drive
            (r"\Device\HarddiskVolume16", "exFAT", "USB"),
            (r"\Device\HarddiskVolume7", "FAT32", ""),
            (r"\Device\HarddiskVolume12", "Btrfs", "Paragon"),
            // Storage Spaces, dynamic disks
            (
                r"\Device\HarddiskDmVolumes\PhysicalDmVolumes\BlockVolume1",
                "NTFS",
                "",
            ),
            (
                r"\Device\Btrfs{01234567-89ab-cdef-0123-456789abcdef}",
                "Btrfs",
                "Data",
            ),
            (r"\Device\VeraCryptVolumeX", "NTFS", "Vault"),
            (r"\Device\TrueCryptVolumeT", "FAT", ""),
            (r"\Device\ImDisk0", "NTFS", "RAM"),
            (r"\Device\RamDisk1", "NTFS", "RAM"),
            // OpenZFS on Windows names its devices as Dokan does
            (
                r"\Device\Volume{0b1bb601-af0b-32e8-a1d2-54c167af6277}",
                "ZFS",
                "tank",
            ),
            // an encrypted folder shown as a drive
            (
                r"\Device\Volume{0b1bb601-af0b-32e8-a1d2-54c167af6277}",
                "FUSE-gocryptfs",
                "",
            ),
            // a driver nobody here has heard of: no reason to say anything
            (r"\Device\SomeVendorDisk2", "NTFS", ""),
            ("", "NTFS", ""),
            ("", "", ""),
        ] {
            is(disk(device, fs, label), Local, "");
        }
    }

    #[test]
    fn a_disk_named_after_a_cloud_service_stays_a_disk() {
        for label in [
            "Google Drive",
            "OneDrive",
            "pCloud Drive",
            "RaiDrive",
            "NAS",
        ] {
            is(disk(r"\Device\HarddiskVolume4", "NTFS", label), Local, "");
            is(disk(r"\Device\VeraCryptVolumeG", "FAT32", label), Local, "");
        }
    }

    #[test]
    fn windows_drives_that_programs_provide() {
        let dev = r"\Device\Volume{6f7ee9d4-0000-0000-0000-54c167af6277}";
        is(disk(dev, "FAT32", "Google Drive"), Cloud, "Google Drive");
        // the account in the label is not repeated
        let two = disk(dev, "FAT32", "Google Drive (lenny@example.com)");
        is(two, Cloud, "Google Drive");
        is(disk(dev, "FUSE-rclone", "remote"), Cloud, "rclone");
        is(disk(dev, "FUSE-SSHFS", "nas"), Network, "SSHFS");
        is(disk(dev, "NTFS", "pCloud Drive"), Cloud, "pCloud");
        // some other program's: nobody knows where its data is
        is(disk(dev, "NTFS", "My vault"), Other, "");
        is(disk(dev, "FUSE", ""), Other, "");
        is(disk("", "FUSE-memfs", ""), Other, "");
    }

    #[test]
    fn windows_network_drives() {
        let smb = r"\Device\LanmanRedirector\;Z:0000000000012345\nas\media";
        is(share(smb, "NTFS", r"\\nas\media"), Lan, "SMB");
        is(share(smb, "NTFS", r"\\192.168.1.20\media"), Lan, "SMB");
        is(share(smb, "NTFS", r"\\nas.local\media"), Lan, "SMB");
        is(
            share(smb, "NTFS", r"\\files.example.com\team"),
            Network,
            "SMB",
        );
        // not connected: nothing but the drive type
        is(share("", "", ""), Network, "");
        is(share("", "NFS", r"\\nas\export"), Lan, "NFS");
        let dav = r"\Device\WebDavRedirector\;Y:0\dav.example.com@SSL\DavWWWRoot";
        is(
            share(dav, "", r"\\dav.example.com@SSL\DavWWWRoot\files"),
            Network,
            "WebDAV",
        );
        is(share(dav, "", r"\\nas@5005\DavWWWRoot"), Lan, "WebDAV");
        is(
            share(
                r"\Device\WinFsp.Mup\sshfs\nas",
                "FUSE-SSHFS",
                r"\\sshfs\nas",
            ),
            Network,
            "SSHFS",
        );
        is(
            share(r"\Device\WinFsp.Mup\server\x", "FUSE-rclone", r"\\server\x"),
            Cloud,
            "rclone",
        );
        is(
            share(r"\Device\WinFsp.Mup\server\x", "FUSE", r"\\server\x"),
            Other,
            "",
        );
        is(share("", "NTFS", r"\\RaiDrive-PC\Drive"), Cloud, "RaiDrive");
    }

    #[test]
    fn windows_shares_of_the_same_computer() {
        // WSL's files are in a virtual disk here
        is(
            share(
                r"\Device\P9Rdr\;W:0\wsl.localhost\Ubuntu",
                "9P",
                r"\\wsl.localhost\Ubuntu",
            ),
            Local,
            "WSL",
        );
        is(share("", "9P", r"\\wsl$\Ubuntu"), Local, "WSL");
        is(share("", "HGFS", r"\\vmware-host\Shared Folders"), Host, "");
        is(share("", "", r"\\VBoxSvr\work"), Host, "");
        is(share("", "", r"\\tsclient\C"), Network, "RDP");
    }

    // ------------------------------------------------------------- Linux

    #[test]
    fn linux_disks_are_local() {
        for fs in [
            "ext4",
            "xfs",
            "btrfs",
            "f2fs",
            "zfs",
            "bcachefs",
            "ntfs3",
            "ntfs",
            "vfat",
            "exfat",
            "apfs",
            "hfsplus",
            "iso9660",
            "udf",
            "squashfs",
            "overlay",
            "tmpfs",
            "fuseblk",
            "ocfs2",
            "gfs2",
            "something-new",
        ] {
            is(linux_place(fs, "/dev/sda1", false), Local, "");
        }
        for name in LOCAL_FUSE {
            is(linux_place(&format!("fuse.{name}"), name, false), Local, "");
        }
        is(
            linux_place("fuse.mergerfs", "/mnt/disk1:/mnt/disk2", false),
            Local,
            "",
        );
        is(
            linux_place("fuse.SpaceKnife.AppImage", "SpaceKnife.AppImage", false),
            Local,
            "",
        );
        is(linux_place("fuse.somefs", "/dev/sdb1", false), Local, "");
        is(linux_place("fuse", "/dev/sdb1", false), Local, "");
        // a Windows drive seen from WSL is a disk of this computer
        is(linux_place("9p", "C:\\", true), Local, "");
    }

    #[test]
    fn linux_servers() {
        for (fs, source, kind, service) in [
            ("nfs4", "nas:/export", Lan, "NFS"),
            ("nfs", "192.168.1.20:/volume1/media", Lan, "NFS"),
            ("nfs4", "[fd00::20]:/export", Lan, "NFS"),
            (
                "nfs4",
                "fs-0123.efs.eu-west-1.amazonaws.com:/",
                Network,
                "NFS",
            ),
            ("cifs", "//nas/media", Lan, "SMB"),
            ("cifs", "//lenny@files.example.com/team", Network, "SMB"),
            ("smb3", "//10.1.2.3/x", Lan, "SMB"),
            ("ceph", "10.0.0.1:6789,10.0.0.2:6789:/", Lan, "Ceph"),
            ("lustre", "10.0.0.1@tcp:/scratch", Lan, "Lustre"),
            ("beegfs", "beegfs_nodev", Network, "BeeGFS"),
            ("afs", "AFS", Network, "AFS"),
            ("fuse.glusterfs", "gluster1:/gv0", Lan, "GlusterFS"),
            ("fuse.sshfs", "lenny@nas:/home/lenny", Lan, "SSHFS"),
            ("fuse.sshfs", "lenny@host.example.com:/", Network, "SSHFS"),
            (
                "fuse.curlftpfs",
                "curlftpfs#ftp://ftp.example.com/",
                Network,
                "FTP",
            ),
            ("fuse.smbnetfs", "smbnetfs", Lan, "SMB"),
            ("fuse.juicefs", "JuiceFS:data", Network, "JuiceFS"),
            ("fuse", "https://dav.example.com/files/", Network, "WebDAV"),
            ("davfs", "http://nas:5005/", Lan, "WebDAV"),
            ("9p", "192.168.1.9", Lan, "9P"),
        ] {
            let p = linux_place(fs, source, false);
            assert!(linux_remote(fs, &p), "{fs}");
            is(p, kind, service);
        }
    }

    #[test]
    fn linux_cloud_drives() {
        for (fs, service) in [
            ("fuse.rclone", "rclone"),
            ("fuse.onedriver", "OneDrive"),
            ("fuse.google-drive-ocamlfuse", "Google Drive"),
            ("fuse.s3fs", "S3"),
            ("fuse.goofys", "S3"),
            ("fuse.gcsfuse", "Google Cloud Storage"),
            ("fuse.pCloud.fs", "pCloud"),
        ] {
            is(linux_place(fs, "remote:", false), Cloud, service);
        }
    }

    #[test]
    fn linux_shared_folders_and_the_unknown() {
        for fs in ["vboxsf", "vmhgfs", "fuse.vmhgfs-fuse", "virtiofs", "prl_fs"] {
            let p = linux_place(fs, "work", false);
            assert!(!linux_remote(fs, &p));
            is(p, Host, "");
        }
        is(linux_place("9p", "hostshare", false), Host, "");
        for (fs, source) in [
            ("fuse.somefs", "somefs"),
            ("fuse", "somefs"),
            ("fuse.gvfsd-fuse", "gvfsd-fuse"),
            ("nfs", "localhost:/remote"), // rclone nfsmount and the like
            ("nfs4", "127.0.0.1:/x"),
        ] {
            is(linux_place(fs, source, false), Other, "");
        }
    }

    #[test]
    fn gnome_mounts_say_what_they_are() {
        let f = |name: &str| gvfs_place(&format!("/run/user/1000/gvfs/{name}/a/b"));
        is(
            f("smb-share:server=nas.local,share=media").unwrap(),
            Lan,
            "SMB",
        );
        is(
            f("sftp:host=example.com,user=lenny").unwrap(),
            Network,
            "SFTP",
        );
        is(
            f("google-drive:host=example.com,user=lenny").unwrap(),
            Cloud,
            "Google Drive",
        );
        assert_eq!(f("mtp:host=Phone"), None);
        assert_eq!(gvfs_place("/run/user/1000/gvfs"), None);
        assert_eq!(gvfs_place("/home/lenny"), None);
    }

    // ------------------------------------------------------------- macOS

    #[test]
    fn mac_volumes() {
        for (fs, source, local, kind, service) in [
            ("apfs", "/dev/disk3s1", true, Local, ""),
            ("hfs", "/dev/disk4s2", true, Local, ""),
            ("exfat", "/dev/disk5s1", true, Local, ""),
            ("ufsd_NTFS", "/dev/disk6s1", true, Local, ""),
            ("macfuse", "/dev/disk7s1", true, Local, ""), // ntfs-3g
            ("macfuse", "gocryptfs", false, Local, ""),
            (
                "smbfs",
                "//lenny@nas._smb._tcp.local/media",
                false,
                Lan,
                "SMB",
            ),
            (
                "smbfs",
                "//lenny@files.example.com/team",
                false,
                Network,
                "SMB",
            ),
            ("nfs", "nas:/export", false, Lan, "NFS"),
            ("afpfs", "afp_0TNrAQ", false, Network, "AFP"),
            (
                "webdav",
                "https://dav.example.com/",
                false,
                Network,
                "WebDAV",
            ),
            ("nfs", "fuse-t:/drive", false, Other, ""), // FUSE-T: a program here
            ("macfuse", "rclone@macfuse0", false, Cloud, "rclone"),
            ("osxfuse", "lenny@nas:/home", false, Lan, "SSHFS"),
            ("macfuse", "Vault@macfuse1", false, Other, ""),
            ("dfsfuse_DFS", "drivefs", false, Cloud, "Google Drive"),
            ("AppleVirtIOFS", "share", false, Host, ""),
        ] {
            is(darwin_place(fs, source, local), kind, service);
        }
    }

    // ------------------------------------------------------------- servers and sources

    #[test]
    fn local_network_names_and_addresses() {
        for host in [
            "nas",
            "NAS",
            "nas.local",
            "nas.local.",
            "box.home.arpa",
            "10.0.0.2",
            "172.16.3.4",
            "192.168.1.20",
            "169.254.3.4",
            "fd12:3456::1",
            "[fe80::1%eth0]",
            "server.internal",
        ] {
            assert_eq!(server_kind(host), Lan, "{host}");
        }
        for host in [
            "example.com",
            "files.corp.example.com",
            "8.8.8.8",
            "172.32.0.1",
            "100.100.1.2",
            "2001:db8::1",
            "local.example.com",
            "",
        ] {
            assert_eq!(server_kind(host), Network, "{host}");
        }
    }

    #[test]
    fn sources_are_shown_without_the_user() {
        for (source, shown) in [
            ("//lenny@nas/media", "//nas/media"),
            ("//DOMAIN;lenny:secret@nas/media", "//nas/media"),
            ("lenny@nas:/home/lenny", "nas:/home/lenny"),
            (
                "https://lenny:secret@dav.example.com/x@y",
                "https://dav.example.com/x@y",
            ),
            ("10.0.0.1@tcp:/scratch", "10.0.0.1@tcp:/scratch"),
            ("nas:/export/a@b", "nas:/export/a@b"),
            ("gdrive:", "gdrive:"),
            (r"\\nas\media", r"\\nas\media"),
            ("", ""),
        ] {
            assert_eq!(without_user(source), shown);
        }
    }
}
