# 不在（或不只在）这台电脑上的东西

SpaceKnife 要让人一眼看出三件事：这个盘是不是本机的；这个文件夹是不是由云盘程序同步的；这个文件的内容是不是只在云端。删除的后果因此不同：同步文件夹里删掉的，云端和其他设备上也会删；网络盘上删掉的是那台服务器上的文件；只在云端的文件删了，本机腾不出空间。本文说明怎样认、界面怎样标、以及哪些事不能做。

我们只陈述事实、给建议：不拦，不多加一次确认，不替用户决定，也不担保云盘程序会怎样做。认不准的不说，或者只说到认得准的那一步。

## 1. 盘的归类

`crates/sk-core/src/place.rs`：纯规则，输入是系统说的话（设备名或来源、文件系统、卷标、服务器路径），三个系统的规则在任何系统上都能测。`volume.rs` 取这些信息。结果在协议的 `VolumeInfo.place` 和 `service`：

| `place` | 含义 | 界面 |
|---|---|---|
| `local` | 本机的盘，包括虚拟硬盘、加密容器、内存盘、可移动盘 | 不标 |
| `lan` | 局域网里的服务器 | 局域网 · 服务器路径 |
| `network` | 别处的服务器，或者看不出在哪里 | 网络盘 · 服务器路径 |
| `cloud` | 云盘、对象存储 | 云盘 · 服务名 |
| `host` | 虚拟机的宿主机共享进来的文件夹 | 宿主机共享 |
| `other` | 某个程序提供的盘，不知道数据在哪里 | 程序提供的盘 |

**没有证据就是本机的盘。** 把本地盘标成网盘，比漏标一个网盘更糟。

`lan` 和 `network` 按服务器的名字或地址分：私有地址、链路本地地址、不带点的名字、`.local` `.lan` `.home.arpa` `.internal` 等结尾算局域网。来源里的用户名和密码不显示（`without_user`）。

### Windows

- `GetDriveType` 说是 `DRIVE_REMOTE` 的：看服务器名和重定向器（SMB、NFS、WebDAV）。`\\wsl$`、`\\wsl.localhost` 的数据在本机的虚拟硬盘里，算本机；`\\vmware-host`、`\\VBoxSvr`、`\\psf` 是宿主机共享。
- 看着是固定盘、其实不是的：看盘符背后的设备（`QueryDosDevice`）。真盘是 `\Device\HarddiskVolumeN`（虚拟硬盘、Storage Spaces、USB 盘也是），WinBtrfs 是 `\Device\Btrfs{…}`，VeraCrypt、TrueCrypt、ImDisk 各有自己的名字：都是本机，不管卷标叫什么。Dokan 和 WinFsp 的盘是 `\Device\Volume{…}`，再看文件系统名（`FUSE-rclone`、`FUSE-SSHFS`）和卷标（Google Drive、pCloud、RaiDrive）。OpenZFS on Windows 也叫 `\Device\Volume{…}`，文件系统是 `ZFS`，算本机。
- `subst` 出来的盘符跟着它指向的盘。
- 程序提供的盘即使自称 NTFS，也没有 $MFT：不走 MFT 快速扫描（`VolumeInfo::is_local_ntfs`）。

### Linux

按 `/proc/self/mountinfo` 的文件系统类型和来源：内核的网络文件系统、FUSE 的网络文件系统、云盘、宿主机共享各一张表；本地的 FUSE（ntfs-3g、exfat、mergerfs、Unraid 的 shfs、gocryptfs、encfs、bindfs、squashfuse、AppImage 等）算本机；不认识的 `fuse.*` 是 `other`。GNOME 把所有服务器挂在 `/run/user/<uid>/gvfs` 一个挂载点下，扫描那里面的文件夹时按文件夹名认（`smb-share:server=…`、`google-drive:…`）。WSL 里的 Windows 盘算本机，照旧提醒「不推荐 · 很慢」。NFS 的服务器是 `localhost` 时（rclone nfsmount、FUSE-T），是本机的一个程序，归 `other`。

### macOS

按 `statfs` 的文件系统类型、来源和 `MNT_LOCAL`。macFUSE 的盘看来源：`/dev/…` 是本机的盘，`rclone`、`用户@服务器:` 各归各的，其他是 `other`。

## 2. 云盘程序同步的文件夹

`crates/sk-core/src/cloud.rs`。文件夹在本机盘上，内容和云端保持一致。

| 系统 | 从哪里知道 |
|---|---|
| Windows | 注册表 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager` 里当前用户的 `UserSyncRoots`（OneDrive、iCloud、Dropbox 等用系统的云文件接口的程序都在）；没开「文件随选」的 OneDrive 看它自己的账户设置；Dropbox 的 `info.json`；Nextcloud、ownCloud 的配置 |
| macOS | 只看路径：`~/Library/Mobile Documents` 是 iCloud，`~/Library/CloudStorage/<服务>-<账户>` 是别的服务。不为判断去列这些文件夹：会弹出系统的权限询问（`privacy.rs`） |
| Linux | Dropbox 的 `info.json`；`onedrive` 客户端的 `sync_dir`；Nextcloud、ownCloud 的配置 |

- 别的程序的配置不可信：最多读 1 MiB，坏了、不是文字、只在云端的都当没有；路径必须是绝对路径，不能是整个盘。
- 只取路径和服务名，不取账户名、邮箱。注册表里的显示名可能带账户，不读。
- 结果保留一分钟。
- 认不出是哪家的，只要文件带「只在云端」的标记，照样说「N 个文件在云端」。

认不出的：Google Drive 的「镜像」文件夹、Insync、MEGAsync（没有稳定的公开位置可查）；macOS 上「桌面与文稿」放进 iCloud 的情况（不去碰这两个文件夹就判断不了，只会显示里面有文件在云端）。

## 3. 不触发下载

- 扫描只列名字和大小，从不打开文件。Windows 上按 `RECALL_ON_DATA_ACCESS` / `RECALL_ON_OPEN` 标出只在云端的文件，占用算 0；macOS 上整个进程不许拉取（`io::no_cloud_downloads`），只在云端的文件夹不进去。
- **以后任何要读文件内容的功能（预览、查重、看压缩包里面），打开文件之前先问 `cloud::contents_here(flags)`**（有扫描结果时），或者 `cloud::contents_here_on_disk(path)`（没有时，看文件现在的属性）。只在云端的、脱机的，不许打开。`cloud.rs` 的测试守着这条规则。按内容识别类型（[identify.md](identify.md)）是第一个这样的功能；它还不读云盘上的文件（`place` 是 `cloud`）。
- 记一笔，还没做：Windows 上逐个文件夹扫描时，如果某个文件夹的列表还没下载过（云盘程序用「按需填充」），列它会让云盘程序去取列表（不取内容）。`NtQueryDirectoryFileEx` 的 `SL_RETURN_ON_DISK_ENTRIES_ONLY` 可以只要本机已有的条目。那是扫描最热的一段，改之前要量过。OneDrive 的列表总是完整的，不受影响。

## 4. 给界面和工具的事实

`NodePlace`（`crates/sk-protocol/src/place.rs`）：一个文件或文件夹不只在这台电脑上时，已知的事实。`tree.node`、`tree.summary`、`BasketItem` 都带 `place`，普通的项是 null。

| 字段 | 含义 |
|---|---|
| `drive` `service` `server` | 它所在的盘；上面挂着别的盘的文件夹，是挂着的那个盘 |
| `synced` | 哪些服务同步它：`inside` 在同步文件夹里，`root` 就是同步文件夹，`contains` 里面有整个同步文件夹。`free_up`：确知这家有「释放空间」（目前只有 Windows 上的 OneDrive） |
| `online_files` `online_bytes` | 内容在云端的文件数，和其中不在本机的字节数；没有数时为 null |
| `not_entered` | 扫描没有进去：`mount` 挂着别的文件系统，`online` 只在云端 |

- `TreeSummaryResult.skipped`：文件夹下面没有进去扫描的地方（网络盘、云盘、另一个盘、只在云端的文件夹），不含 `/proc` 这类系统自己的。
- 帧的 `flags` 列（[protocol.md](protocol.md) 4.1）：512、1024、2048、4096。
- 工具层（`crates/sk-server/src/tools/place.rs`）：结果里的 `location`，见 [mcp.md](mcp.md)。

## 5. 界面

一套样子：图标 + 文字 + 一种颜色，`lib/places.ts` 决定说什么，`components/ui/PlaceMark.vue` 画。从不只靠颜色。

| 语气 | 图标 | 颜色 `color.place.*` | 用在 |
|---|---|---|---|
| `net` | `networkDrive` | 淡紫 | 局域网、网络盘、宿主机共享 |
| `cloud` | `cloud` | 天蓝 | 云盘、同步的文件夹、只在云端的文件 |
| `other` | `virtualDrive`（虚线的盘） | 中性灰 | 程序提供的盘 |

- **可视化**（`visual/places.ts`）：同步的文件夹，标题前有云的图标，边框用云的颜色（在实心的块、条、扇区上取两个主题里更显眼的那个深浅，`placeEdge`）；没有进去扫描的地方和只在云端的文件画成空心（斜纹、虚线边），因为这里没有实在的东西；下载了一部分的文件照常画实心，加图标和边框。现在的面积都按占用算，占用为 0 的画不出来：没有进去扫描的地方在详情栏里列出，点一处就去单独扫描它；空心的画法留给以后按逻辑大小看的时候。
- **删除**（`lib/placeNotes.ts`、`components/shell/PlaceNotes.vue`）：只吃 `BasketItem` 的几个字段，别处要问删除时直接拿去用。抽屉里说一两句，确认框里每件事说一次。整个同步文件夹被包在某一项里时，说「可能一起删掉」：云盘程序发现自己的文件夹不见了会怎样，各家不同。
