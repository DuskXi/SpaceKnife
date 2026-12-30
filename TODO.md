# TODO

离最终发布还没做完的事。里程碑定义见 [docs/PLAN.md](docs/PLAN.md) 第 8 节，界面需求见 [docs/UI-SPEC.md](docs/UI-SPEC.md)。完成一项就勾掉，挂起的写明原因和恢复条件。

## 挂起

- **M7 原生 UI**（2026-10-18 起挂起，暂不做）
  - spaceknife-client 共享视图层
  - Qt（PySide6）与 WinUI3（win32more）各自实现全部界面（UI-SPEC 512 条需求），两者逻辑与视觉一致
  - 两端各实现三种可视化组件：`drawlist.v1`、`flame.v1`、`polar.v1`（几何、标签、缝、命中和配色按 [docs/visuals.md](docs/visuals.md)），并通过同一套一致性测试
  - 三端 golden 截图对比（含火焰图和火焰-极坐标图）
  - 受影响的后续项：M8 里 Qt / WinUI3 的 PyInstaller 打包和 Windows App Runtime 安装一并挂起
  - 恢复条件：用户决定恢复；2026-11-08 起后端是 Rust，恢复时两端接到 Rust 后端（协议 v1、`spaceknife-cli serve`）上，Python 的共享视图层不再适用（挂起，不是取消）

## macOS（2026-10-19 恢复）

- [x] dmg 打包：arm64 与 x64 各在对应架构的 Mac 上构建（GitHub Actions「macOS build」，手动触发），ad-hoc 签名、未公证；README 写明第一次打开的放行步骤
- [x] 实机试用（Intel Mac，2026-10-19）：放行流程可用；发现并修好了数据卷重复计数（进度卡 99%）、扫描期间被删文件夹导致的扫描失败、磁盘负载测不到、云盘触发下载、逐个弹权限，并用 getattrlistbulk 提速
- [ ] 再次实机验证（Intel Mac）：上面这些修复、FSEvents 监控（数据卷路径经 firmlink 映射）、回收站（`NSFileManager`）、标题栏与菜单
- [ ] Developer ID 签名与公证（等 Apple 开发者账号审核）：Hardened Runtime、权限声明、notarytool、CI 里用 Secrets 自动签名
- [ ] Homebrew cask（官方仓库要求通过 Gatekeeper，等公证）
- [x] macOS 便携版（2026-10-25）：`mac-<架构>-portable.zip`（`SpaceKnife.app` 旁边一个 `data`，ditto 打包），「macOS build」里解开、校验签名、便携模式冒烟、无缝更新端到端；App 转移时从挂载表找回原位置
- [ ] macOS 便携版实机验证（Intel Mac）：从「下载」解压后直接打开（带隔离属性，会触发 App 转移）能用到旁边的 `data`；放行流程；无缝更新后不再要求放行；放在外置盘（exFAT）上
- [ ] Mac App Store（可选）：沙盒下用户授权整盘，访问权要用隐式安全范围书签传给后端子进程，先做概念验证
- [x] 应用内引导开启「完全磁盘访问权限」（扫描前的说明框直接打开系统设置的对应页面；设置「扫描范围 › 受保护的位置」）

## M4 收尾

- [x] 满速 MFT 扫描实测：验收「C: 级卷 < 10 s」（2026-10-23，用户要求把 MFT 快扫挪进 Rust 并发时一并实测）：助手读解析 C: 886 万项满速 1.86 s、均衡档 2.76 s，后端建树 0.36 s；应用里均衡档从开始到建好树 4.7 s（之前 19.3 s，各 n=3–4）。见 docs/native.md §5
- [ ] 限速精度实测：稳态 5 s 均值 ≤ 上限、单点超出 ≤ 5 个百分点、改档 3 s 内收敛
- [x] 负载口径（用户 2026-10-18 决定）：限速继续按「忙碌度 / 队列深度」折算的占用计算；任务管理器式的「活动时间」显示在旁边作参考（状态栏、扫描详情、负载曲线的点线）
- [x] 硬扫描结果归并向量化（`NodeStore.ingest_slice`）：每个列表 30–78 µs → 1–3 µs，瓶颈转到系统目录枚举
- [x] Linux 的提权助手（0.3.3）：pkexec + polkit，目前只给「本机磁盘」读磁盘自己的记录（`disk_health`），点按钮才请求；macOS 不需要（0.3.4 不提权就能读 NVMe 的记录；0.3.5 的 Rust 后端还没移植这段，见「本机统计页面」），`elevate=True` 仍返回 `not_supported`
- [ ] W2 扫描摘要卡（扫描中选中某块时，详情面板顶部的进度 + 档位 + 负载）
- [ ] 日志面板「扫描统计」页复用负载曲线与并发

## M5 文件变化钩子

- [x] Windows：ReadDirectoryChangesExW + USN 日志补偿（助手 `query_usn` / `read_usn`）
- [x] Linux：inotify（额度 + 轮询对账）；macOS：FSEvents（未实机验证）
- [ ] Linux fanotify（需要 Linux 提权助手）
- [x] 增量流水线：定点重扫、合并进节点表（relist、压缩、视图 id 重映射）
- [x] 树图元素闪烁（变化提示；减少动画时静态角标）
- [ ] 「快照后变化」
- [x] 已停止扫描的「继续扫描」（从停下的位置补扫）
- [x] F5「重新扫描当前视图」
- [x] 验收：并发写入压测无事件丢失，或溢出可检测并补扫（Windows 与 Linux）
- [ ] 长时间运行（10 万次变化）后的压缩与内存：未在用户盘上做长时间压测
- [x] W2 的「正在扫描」标示（UI-W2-04 / UI-TM-42）：视图根以下 3 层里还没扫完的文件夹画强调色呼吸描边

## M6 管理与分析

- [x] W5 统一右键菜单（键盘 Shift+F10 / 菜单键、结果列表行同样可用）、复制路径四种格式、删除篮（去重与吸收、可释放空间、硬链接与云占位、占用检测）、移到回收站与撤销、5 秒延迟的永久删除；MFT 伪目录里的项在后端拒绝
- [ ] 系统原生 Shell 菜单（右键菜单里的「系统菜单…」，Windows IContextMenu / Linux 文件管理器）
- [x] W6 快照对比：变化树（只保留有变化的项）、面积 = 变化量、增长 / 减少色阶与图例、「新增 / 已删除」角标、净增长与写满预测、增长 / 减少排行（变化单元）与原因注释、悬停卡、快照时间轴、交换两端、「现在」随文件变化更新
- [ ] W6 对比报告导出（「更多对比选项 › 导出对比报告」）；对比模式下分屏
- [ ] W6 对比认出搬到另一块盘上的东西：同一块盘上的已经认得出（0.3.8）；接口留好了，做法写在 docs/manage.md 3.1 末尾
- [x] W7 完整设置：文件类别编辑（拖动排序、取色、改名、扩展名、恢复默认）、标签显示名与清除已保存的标签、高级页（设置导出 / 导入、从 SpaceSniffer 导入、全部恢复默认、扫描助手、缓存与快照）、字号 / 层级对比 / 边框对比 / 元素比例 / 帧率 / DynaSmooth / 鼠标拖尾
- [ ] DynaZoom（缩放过程中实时重排）：需要后端按中间矩形逐帧布局，设置项先锁定
- [ ] 改键（`keys.preset` 与自定义键位，含 SpaceSniffer 经典键位）：设置页现在只列出当前键位
- [x] 模板导出（SpaceSniffer 模板语言、5 个内置模板、CSV / JSON / HTML）与命令面板「导出报告…」
- [ ] 自定义导出模板的保存与编辑（`export.check` 已有诊断；SpaceSniffer 配置里的自定义模板现在只列为「不导入」）
- [x] 命令行 `spaceknife run`（scan / load / filter / save / export / autoclose / help，@delim= / @parser=OS）
- [x] 洞察规则库（110 条内置规则，用户 TOML 规则），用于 W6 变化原因注释
- [ ] 洞察卡片（详情面板 UI-MAIN-41/42：这是什么、能不能清理、清理命令）
- [ ] 「预览」（Space，命令面板 item.preview）
- [ ] 验收：UI-SPEC W5、W6、W7 逐条勾选（上面未勾的项除外）

## M7.5 国际化（i18n）

- [x] 文案资源化：界面、日志与事件、设置项、命令面板、错误信息、导出报告、命令行（后端 + Electron，见 [docs/i18n.md](docs/i18n.md)）
- [x] 简体中文与英文两套资源（英文约 1,550 条，按区域分文件，术语表统一）
- [x] 首次启动按系统语言自动选择（Windows / Linux / macOS；Electron 把系统界面语言传给后端），设置里可切换、即时生效
- [x] 数字、大小单位、日期：两种语言同一格式；相对时间、时长与常见计数有英文单复数
- [x] 过滤语法：关键字只有一套 ASCII 写法；内置类别名两种语言都能用（英文界面显示 Video / Pictures …，中文名作别名）
- [x] 检查脚本 `tools/i18n_check.mjs`（含在测试里；0.3.x 时是 Python 版）：没有遗漏的硬编码文案、每条都有英文
- [ ] 英文复数仍有少数「1 items」式的说法（计数文案多，按需逐条加单数）

## M8 打包与发布（Windows 与 Linux）

- [x] 应用图标：用户选定「D 斜切」（`design/app-icon/spaceknife.svg`）；由母版生成 Windows `.ico`（0.3.5 起用 `pnpm tauri icon`，见 [design/app-icon/README.md](design/app-icon/README.md)）（16–256，10 个尺寸）、Linux hicolor PNG（16–512）、窗口图标；NSIS 安装 / 卸载图标、`.desktop`；标题栏标识改成同一个图形
- [x] 安装包：Windows NSIS；Linux deb / rpm / AppImage（0.3.x 的 Electron 版用已删的 `tools/build_package.py`；0.3.5 起见 [docs/packaging.md](docs/packaging.md)）
- [x] 冻结后端（0.3.x；0.3.5 起后端是 Rust，没有冻结的 Python 后端）：PyInstaller onedir，扫描助手与工作进程走同一个可执行文件；Linux 包的 glibc 下限 2.34 有检查
- [x] 冒烟测试：Windows 11 上 `win-unpacked`，WSL（Ubuntu 22.04）上 `linux-unpacked` 与 AppImage（0.3.x 的 `packaging/smoke_app.py`；0.3.5 起是 `packaging/smoke-app.mjs`）
- [x] Windows 安装包本身：静默「仅当前用户」安装、冒烟、卸载，卸载后与安装前一致（Windows 11）
- [ ] 干净机器安装测试：Windows 10、RHEL 9、Ubuntu 22.04（装 / 运行 / 扫描 / 卸载；deb / rpm 还没实际安装过）
- [ ] Windows 代码签名：没有证书时先发未签名包（SmartScreen 会提示）
- [x] 许可证 MIT；安装包带第三方许可清单（Rust、界面 JavaScript 与字体；由 `apps/desktop/scripts/prepare-bundle.mjs` 生成）
- [x] 项目主页 `https://github.com/DuskXi/SpaceKnife`；发布包里不带构建机路径（发布构建重映射路径，`tools/package_checks.mjs` 检查）
- [x] 包体积：只 strip 没被 auditwheel 改过的库（libpython、zstandard、原生扩展）——不再适用：0.3.5 起没有 Python 后端
- [x] 更新提示（2026-10-20）：每天最多一次检查 GitHub 发布；修订号只显示徽章，次版本号左上角挂卡片，主版本号弹对话框；一键下载对应安装方式的文件并按 SHA256SUMS 校验，Windows 安装包一键安装（docs/packaging.md「更新检查」）
- [ ] 设计图标集里加一个「下载」图标（现在用旋转 180° 的向上箭头）
- [x] **无缝更新与零残留卸载**（2026-10-21 用户决定，0.3.3 在 dev 上做完；端到端测试 `packaging/update-e2e.mjs`（0.3.x 时是 `update_e2e.py`）在「Portable build」里跑）
  - **更新方式**：后台下载并按 SHA-256 校验，下载好后更新卡片给出两个大按钮：「无缝更新」（静默安装或换文件后重新打开，不弹安装向导）和经典方式（安装向导、磁盘映像、安装包，便携版和 AppImage 是自己替换）。用户点了才安装，扫描进行中要再点一次确认；从不自己安装，也不做全自动安装的选项。次版本 / 主版本还能「跳过 0.4.x」/「跳过 1.x」，整个系列不再提示（「关于与更新」里恢复）。
  - **下载位置**：更新文件放进数据目录下的 `updates`，不再放「下载」文件夹（现在每次更新都会在「下载」里留下一个 130 多 MB 的安装包）。装完即删，启动时清掉过期的。
  - **Windows 安装版**：运行新安装包时带 `/S`，安装范围和当前一致（`/currentuser` 或 `/allusers`；所有用户安装的会弹一次管理员确认），装完重新打开。
  - **便携版**：下好后解压到旁边，退出时替换程序文件，保留 `data`，再重新打开。
  - **AppImage**：退出时直接替换文件。
  - **deb / rpm**：不变，仍交给系统的软件安装器（以后可以做软件源）。
  - [ ] **macOS**：等公证之后再做（现在仍是打开磁盘映像，由用户拖进「应用程序」）。
  - **卸载**：
    - 总是删除：`%APPDATA%\SpaceKnife\electron`（界面缓存）、旧版本留下的 `%APPDATA%\spaceknife-electron`、`updates` 文件夹。
    - 快照、设置和日志：卸载向导里加一个「同时删除快照、设置和日志」勾选框，默认不勾。
    - 更新时旧卸载程序也会运行（带 `--updated`），这时绝不能删数据。
  - **风险**：没有代码签名时，「未签名程序静默运行下载来的安装包」可能被个别杀毒软件当成可疑行为。完整性靠发布里的 SHA-256 保证。
  - **设置里的「关于与更新」页**（2026-10-21 用户要求）：没有新版本时也能打开，看版本信息和时间线。
    - **版本卡片**：当前版本、安装方式（安装版 / 便携版 / AppImage…）、提示哪些版本、上次检查时间和下次检查时间。
    - **状态**：已是最新 / 有新版本 / 已下载，重启即可更新。
    - **按钮**：「检查更新」、更新卡片里的「无缝更新」和经典方式、「前往发布页」；被跳过的系列在这里「恢复提示」。
    - **组件版本**：SpaceKnife、Electron、Chromium、Node、Python、协议版本和系统，附「复制版本信息」，方便报告问题。
    - **时间线**：所有发布从新到旧排列。
      - 每一条显示版本号、日期、是否预发布，并标出「当前」和「新」。
      - 展开可以看发布说明：用帮助页的 Markdown 渲染，链接在浏览器里打开。
      - 离线时显示缓存的内容。
    - **后端**：更新记录现在只保存每个渠道最新的一版（`update.trim`），要改成保存最近约 30 个发布的历史，并限制每条发布说明的大小。
    - 「自动检查更新」和「提示哪些版本」两项设置移到这一页，「常规」里留一个入口。
- [x] 便携版（小众软件用户请求）：Windows x64 zip、Linux x64 tar.gz，程序旁的 `data` 文件夹存放全部数据（GitHub Actions「Portable build」，解压后以便携模式冒烟）
- [x] Windows / Linux ARM64 便携版（2026-10-25）：「Portable build」在 `windows-11-arm`、`ubuntu-22.04-arm` 上构建 `win-arm64` / `linux-arm64` 便携包并跑冒烟和无缝更新测试；便携版更新按处理器架构挑包（Windows on ARM 上的 x64 便携版会换成 arm64 版）
- [ ] ARM64 真机试用（Windows 11 ARM 笔记本、树莓派 5 之类的 ARM Linux）：扫描、MFT、监控、回收站、无缝更新
- [ ] ARM64 安装包（NSIS arm64、deb arm64、rpm aarch64、AppImage aarch64）：文件名、更新挑包和发布清单都要跟着改。32 位 Windows：暂不做

## 索引扫描调研：Btrfs / ReFS / XFS（2026-10-21 记下）

**现状**
- 只有两条扫描路径：
  - NTFS：经提权助手读原始 `$MFT`，用 USN 回放修正。
  - 其他文件系统：一律并行硬扫描。Windows 用 `NtQueryDirectoryFile` / `FileIdExtdDirectoryInfo`；Linux 用 `open` + `getdents64` + 每项一次 `fstatat`；macOS 用 `getattrlistbulk`。
- [docs/PLAN.md](docs/PLAN.md) 3.1 节规划了 Linux 上 Btrfs `TREE_SEARCH` 和 XFS `bulkstat`，作为需要提权、可选的索引扫描，还没实现。
- Windows 上的 ReFS 卷（包括 Windows 11 的开发人员驱动器 Dev Drive），以及 WinBtrfs 驱动挂载的 Btrfs 卷，现在都走硬扫描。
- `crates/sk-core/src/volume.rs` 已能识别 `fs_type`，可以按卷选择扫描后端。

**要调研的点**
- [ ] **Btrfs（Linux）**
  - [ ] 用 `BTRFS_IOC_TREE_SEARCH_V2` 读 FS tree：
    - `INODE_ITEM`：大小、实际占用、时间；
    - `INODE_REF` / `DIR_INDEX`：名字和父目录；
    - `EXTENT_DATA`：实际占用、压缩、inline extent。
    - 需要 `CAP_SYS_ADMIN`，所以走提权助手，只读。
  - [ ] 子卷：每个子卷一棵 FS tree。只扫挂载的那个子卷，还是带上嵌套子卷？跨子卷的边界怎样对应「不跨挂载点」？
  - [ ] 快照和 reflink 共享的 extent：要像 APFS clone 那样给出「独占大小」，口径与 `btrfs filesystem du` 对齐。
  - [ ] 增量：按 transid 过滤（类似 `btrfs subvolume find-new`），能否用来做增量重扫和监控补偿。
  - [ ] 速度：在大量小文件的卷上，和并行硬扫描比较耗时与 IO 量。
- [ ] **XFS（Linux，RHEL 默认文件系统）**
  - [ ] `XFS_IOC_BULKSTAT`（v5 接口）能批量读 inode 属性，但没有名字和父目录。名字有两种来源：
    - 照常读目录；
    - parent pointers（`XFS_IOC_GETPARENTS`）：需要较新的内核，且建文件系统时开了 `parent=1`，待核实，RHEL 9 很可能没有。
  - [ ] 测「bulkstat + 读目录」的组合是否明显快于 `getdents64` + `statx`；不快就不做。
  - [ ] 同样需要 `CAP_SYS_ADMIN`，走提权助手。
- [ ] **ReFS（Windows）**
  - [ ] 没有公开的、类似 `$MFT` 的原始格式，不打算解析磁盘结构。
  - [ ] 调研系统接口：
    - `FSCTL_ENUM_USN_DATA` 能否像在 NTFS 上那样枚举全卷（ReFS 的 USN 日志支持情况待核实）；
    - `FSCTL_GET_REFS_VOLUME_DATA`；
    - 128 位文件 ID 的处理。
  - [ ] 块克隆（block cloning）共享的空间要算「独占大小」，Dev Drive 上很常见。
  - [ ] 监控：ReFS 上 USN 日志能否和 NTFS 一样用来补偿。
- [ ] **ext4（Linux）**
  - [ ] 没有批量读 inode 的 ioctl。唯一的办法是提权后直接读块设备（libext2fs，或自己解析 inode 表和目录块），风险和工作量都大，先评估值不值得。
- [ ] **Btrfs（Windows，WinBtrfs 驱动）**
  - [ ] Linux 的 ioctl 在这里不可用。调研 WinBtrfs 有没有自己的 FSCTL 可以批量枚举（它的 shell 扩展用到的接口），是否支持 `FSCTL_ENUM_USN_DATA`。
  - [ ] 都不行就继续走硬扫描。用户量小，优先级最低。
- [ ] **共同要做的**
  - [ ] 作为可插拔扫描后端接入：按 `fs_type` 选择；索引扫描失败或没有权限时自动回退硬扫描，界面上说明用的是哪种。
  - [ ] 提权助手协议加只读命令。和 Linux 上读磁盘寿命记录一样，只在用户点击后请求授权。
  - [ ] 正确性对照：总量与 `du` 和系统报告的差、硬链接只计一次、稀疏和压缩文件、快照和克隆的共享空间。
  - [ ] 基准测试要设上限（时间、读取量），不在用户的盘上做持续的重 IO。
  - [ ] 结论写回 docs/PLAN.md 3.1 节：做哪些、不做哪些、为什么。

## 重复文件检测（2026-10-22 记下）

**目标**：找出内容完全相同的文件，按能腾出的空间排序，选好保留哪一份后放进删除篮。只读，不改文件。

- [ ] **分几步筛，尽量少读盘**
  - [ ] 按大小分组：节点表里已有大小，不读盘。去掉只有一个文件的大小和 0 字节文件。
  - [ ] 同一组里先读每个文件头尾各一小块（比如 64 KiB），算快速哈希再分组。
  - [ ] 剩下的再算整个文件的哈希（BLAKE3 或 xxh3-128），在 Rust 里多线程算；要不要再逐字节比一遍，待定。
- [ ] **不算重复的**
  - [ ] 同一个文件的多个硬链接（`ino` / `nlink`，`HARDLINK_DUP`）。
  - [ ] 云盘占位文件：读内容会触发下载，跳过并说明。
  - [ ] 系统和程序目录默认不列，或者单独提示风险（例如 `C:\Windows\WinSxS` 本来就靠硬链接）。
- [ ] **共享空间**：NTFS / ReFS 块克隆、APFS clone、Btrfs reflink 的文件内容相同，但不占两份空间。「能腾出多少」要分开算，和索引扫描调研里「独占大小」的口径一致。
- [ ] **读盘要守规矩**
  - [ ] 遵守磁盘负载上限（`IoGovernor`），可以暂停和取消，显示进度和剩余量。
  - [ ] 结果按路径、大小、修改时间、文件 ID 缓存，下次只重算变过的文件；实时监控发现变化时，受影响的组失效。
  - [ ] 基准测试设上限（时间、读取量），不在用户盘上做持续的重 IO。
- [ ] **内存**：候选只记节点 id（int32），哈希只给有同大小伙伴的文件算；按每个候选文件 32–48 B 估算，写进 docs/memory.md。
- [ ] **界面**
  - [ ] 结果按组列出：每组的份数、单份大小、能腾出的空间（份数减一乘大小）。
  - [ ] 可视化里高亮同组的其他文件；悬停卡写「另有 N 份相同内容」。
  - [ ] 选择保留哪一份：最旧、最新、指定的文件夹优先，或者手动挑。
  - [ ] 加入删除篮，复用它的去重、占用检测和回收站。
  - [ ] 命令面板和右键菜单加入口（整个扫描，或者选中的文件夹）。
- [ ] **以后再说**：在同一卷上把重复文件换成硬链接（风险高：改一份会改到全部）。
- [ ] **调研**：TreeSize、WizTree、dupeGuru、czkawka 怎么做筛选和保留规则，取舍写进 docs/PLAN.md。

## 硬扫描的准确性与开销（2026-10-22 调查）

起因：试过「按文件 ID 打开子目录」，结果在 C: 上悄悄漏扫了三分之一，在 WinBtrfs 上无限循环，后来去掉了（经过见 [docs/native.md](docs/native.md) 2.2「试过但去掉的」）。同时对照了小众软件论坛上各款空间分析软件在 WinSxS 上结果不一致的讨论。

- [x] **非 ID、只保留访问时间的硬扫描：冷热缓存实测与整盘核对**（2026-10-22）：C:（NTFS 876 万项）、ReFS 盘（321 万项）、WinBtrfs 盘（149 万项）各冷 2 次、热 2 次，逐个文件夹与参照（C: 读 MFT，ReFS 盘和 WinBtrfs 盘用 Python 遍历器）比对，没有漏扫和扫错，差异都能归到期间的文件变动或已知的有意差异（docs/native.md 2.2）。
- [x] **子目录相对父目录句柄、按名字打开**（`relative_open`，默认开；代替按 ID 打开）：每个目录打开后核对文件 ID；重解析点、没有 ID、名字带 `\`、接近长度上限的都按完整路径；WinBtrfs 的 FileIdExtd ID 不可信时改用 FileIdBoth。热缓存 ReFS 盘快约 25–30%、C: 约 4%，冷缓存看不出差别；三块盘逐个文件夹比对一致（docs/native.md 2.2）。
- [x] **保留访问时间在受保护的系统文件夹里不起作用**：`C:\Windows\WinSxS`、`DriverStore\FileRepository` 等只给 TrustedInstaller 写权限，管理员打开 `FILE_WRITE_ATTRIBUTES` 也被拒（系统盘上约 16% 的文件夹），硬扫描整个 C: 仍写 0.25–0.7 GB。不启用 `SeRestorePrivilege`（2026-10-22 用户决定）：这些文件夹照常列，关键是结果不能错、扫描要快，WinSxS 这类文件夹不占多数。
- [x] Rust 单元测试（`cargo test --lib`，含 Windows 上相对打开的 ID 核对测试）在 CI 的 Python 任务里三个系统都跑（「Native unit tests」）。
- [ ] WinBtrfs 上的硬扫描用时在约 1 s 和约 5.8 s（每次读 1.2 GB）之间跳，和开不开相对打开无关，看起来是 WinBtrfs 自己的缓存。查清楚是不是 `FileIdExtdDirectoryInformation` 让它多读了 inode。
- [x] **Windows 硬扫描的硬链接只计一次**（2026-12-22，docs/native.md 2.2）：用目录列表里已有的文件 ID，不多花系统调用；硬扫描、MFT 扫描和三个平台的实时监控统一算在路径排在最前的名字上。
  - [x] ReFS 盘：128 位的文件 ID 无损压进 `ino`（`refs_ino`）。
  - [ ] WinBtrfs 盘：代码已写好，默认关（`SPACEKNIFE_WIN_BTRFS_LINKS=1`）。在真的 WinBtrfs 盘上只读核对一遍再默认打开：`FileIdBothDirectoryInformation` 给文件的 ID 和句柄上的一致、同一文件的几个名字相同、不同快照里的文件不同。
- [ ] **文件夹的独占 / 共享占用**
  - 像 DISM `/AnalyzeComponentStore` 那样分开显示。本机 WinSxS：独占 17.15 GiB，与别处共享 8.00 GiB。
  - 范围：硬链接，加上块共享（ReFS 块克隆、Btrfs reflink、APFS clone、NTFS 重复数据删除）。口径和上面「索引扫描调研」「重复文件检测」里的独占大小一致。
  - [ ] 先做设计调研：各文件系统用什么接口拿到共享 / 私有的大小、要不要提权、每个文件多花多少；每个文件夹的独占部分怎样高效算（每组共享的文件求最近公共祖先）；详情面板、树图提示和删除篮怎么显示。结论写进 docs/。
- [x] **Linux 硬扫描不改目录的访问时间**（0.3.4：打开后 `fcntl(F_SETFL, O_NOATIME)`，被拒照旧；测试见 docs/native.md 2.2）
  - 做法：目录属于当前用户（父目录列表里有 `st_uid`）或有 `CAP_FOWNER`（提权助手）时，用 `O_NOATIME` 打开；被拒就照旧打开。
  - 为什么要做：`relatime` 下每个目录每天最多写一次，但一天里的第一次扫描会改写自己所有目录的 inode。Btrfs 上更新访问时间还要写时复制元数据，并拆开快照之间共享的元数据。
  - 验证方法同 Windows：扫描前后访问时间不变，三遍逐个文件夹比对一致。
  - macOS 没有对应的开关。
- [ ] **Linux 硬扫描的 CPU 大头是每项一次 `fstatat`**（2026-10-22 在 WSL 上重测：热缓存时列目录线程只忙 8–17%，瓶颈是主线程归并，`statx` 改变不了总用时，先不做；硬链接去重已挪进原生 `LinkSet`，热缓存快约 22%。剩下的主线程开销是 `ingest_slice`，约 0.25 µs/项；2026-10-23 归并移进 Rust 后 WSL 根分区热缓存 0.34 → 0.26 s，见 docs/native.md 2.3，主线程归并仍占约 50–60%，其中含等 GIL）
  - WSL 实测 /usr（22 万项）：约 1.2 µs/项，约占 CPU 的三分之二。
  - 按完整路径打开和相对父目录 `openat` 没有可测出的差别，所以 Linux 不做 Windows 那种按 ID 打开。
  - 可以试：`statx` 只要用到的字段，并加 `AT_STATX_DONT_SYNC`（主要对 NFS / SMB 挂载有用）。
  - 真正的大提速要靠上面「索引扫描调研」里的提权读元数据。
- [ ] **重新测线程数和 CPU 的关系**（Linux/WSL 2026-10-22：4–32 个线程用时相同，瓶颈不在列目录；Windows 还没重测）
  - 之前「超过 8 个线程只多花 CPU、不提速」的数据，来自有 bug 的按 ID 打开版本（少扫了三分之一），作废。
  - 用正确的版本、按扫描器的调度方式，重测 8 / 16 / 32 个线程的用时和 CPU。
  - 再决定动态线程算法要不要盯「每 CPU 秒列出的项数」；默认上限仍按核数。
- [ ] **WinBtrfs 上名字含 `\` 的 Linux 文件打不开**
  - 现状：WinBtrfs 盘上一份 Linux 的 `usr` 里有 8 个，例如 systemd 的 `app-chromium\x2dbrowser-.scope.d`。Windows 上 `\` 是分隔符，按路径打不开，现在记为错误。
  - 可以试：相对父目录句柄、按单个名字打开（`RootDirectory` + 名字）。先查清 WinBtrfs 怎么把这类名字映射给 Windows。
- [ ] **改打开或列目录的方式之前，先在真实的整盘上比对**
  - 做法：设 `SPACEKNIFE_TEST_SCAN_ROOT=<盘或目录>`，跑 `test_native_scan_of_a_real_tree_matches_the_python_walker`。Python 遍历器在前后各扫一次，排除扫描期间的文件变动。
  - 教训：按 ID 打开那次只比了项数和两个小目录，漏掉了 C: 的三分之一。
  - 考虑在发布检查里固定跑一次（C: 加一块非 NTFS 的盘）。

## 硬扫描的 IO 饱和（2026-10-23，第一步）

IO 饱和调查的最终报告（仓库外）建议分步落地：先做第一轮已验证、与载体池设计无关的 CPU 和内存项，再用载体池替换每个 Python 线程一个的 rayon 小池，然后才是控制器。原则：一套可移植的策略，不做只对这台机器成立的东西（绑 P 核、按卷写死的线程数）。

- [x] 第一步（0.3.4，每项一个回退开关，整盘 A-B-A 比对见 docs/native.md 2.2 末尾）：
  - [x] Windows 省掉收尾的目录查询（`skip_final`，只在本地 NTFS、ReFS、WinBtrfs，缓冲区放不下另一项时照发；重解析点的列表不省；每次调用里每个根自检头 64 个、之后 64 个抽 1 个，发现多出项就对这个根停用；核验模式 `_verify_final`）。评审后默认关，`SPACEKNIFE_WIN_SKIP_FINAL=1` 打开：省的是 CPU，靠的是文件系统填缓冲区的方式
  - [x] 相对打开先按 "." 项的文件 ID 核对（`dot_check`），不符或缺失时照原来的方式查句柄。测不出收益，评审后默认关，`SPACEKNIFE_WIN_DOT_CHECK=1` 打开
  - [x] 系统设置不更新访问时间的卷上不保留访问时间（`keep_where_updated`，只信 ReFS 的 1、NTFS 的 1 / 3）
  - [x] 归并移进 Rust、逐项那一遍放开 GIL（`SliceFold`，docs/native.md 2.3；`SPACEKNIFE_PY_FOLD=1` 回退）
  - [x] 快照边压缩边写，zstd 最多 4 个线程，name_off 分块换基（docs/memory.md §4）
  - [x] Linux glibc：mmap 阈值 4 MiB、arena 最多 4 个，扫完和空闲时 malloc_trim（docs/memory.md §8；`SPACEKNIFE_GLIBC_DEFAULTS=1` 回退）
  - [x] 预派发切片（在途切片 = 1.5 × 列目录线程）：默认线程放置下热缓存 C:\Windows 按轮交替 8 次，墙钟 0.97 倍 [0.90–1.05]、CPU 0.98 倍，没有确定的收益（第一轮的 −4–5% 是绑 P 核时测的；归并移进 Rust 之后列目录线程已忙 91%），**不做**。
- [ ] 第一步里还没做的一项（等用户决定）：NodeStore 的列放进预留地址空间、按需提交（第一轮：880 万行模拟 append 0.46 → 0.14 s，扫描结束时提交等于实际用量）：生命周期、提交失败回退、映射模式切换要设计，还差在 ReFS 盘上端到端测。
- [ ] 第二步：载体池替换 rayon 小池（宽度先固定为今天的值），之前先查清同宽度下 ReFS 盘冷缓存慢约 30% 的原因，补上 POSIX 的 fd 预算和资源错误重排。并发提高以后在大并发下重测 glibc 的 `M_ARENA_MAX=4`（docs/memory.md §8）。
- [ ] 两块 NVMe 数据盘（NTFS、ReFS）冷缓存每臂至少 8 轮，按每次运行的读延迟分层或配对，确认第一步在这两块盘上冷缓存没有变慢（评审：按中位数慢 33%，但盘的延迟状态在两次运行之间差 5 倍）。
- [ ] 第三、四步：governor 的上限交给 Rust；控制器先作为默认关闭的选项（报告 §2.4 的几处先修，离线回放后再实机验证）。
- [ ] 不做：父目录拒绝写属性就让子目录直接普通打开（预测错的文件夹会被更新访问时间，改变了访问时间行为）；绑 P 核及类似的机器专用设置。

## 0.3.5（Rust 重写）遗留

Rust 后端合进来时还没补上的（原来记在 `crates/PORTING-BACKEND.md` 的「Known gaps」）：

- [ ] macOS 的 NVMe 健康记录：见「本机统计页面」，0.3.6 之后的版本移植（2026-11-12 定：不进 0.3.6），在 Intel Mac 上实测
- [ ] `ops::names` 仍是文件操作模块自己的一份扫描名字检查（`ops/names.rs`、`ops/win.rs` 里的 `TODO(scan)`），和扫描器的合成一份
- [ ] 两个 SpaceKnife 同一刻存设置，有一个会报错（2026-12-30 从测试里看出来；0.3.8 之后修）：`SettingsStore::save` 都先写 `settings.tmp` 再改名，一个改完名，另一个就找不到它了。临时文件换成各自的名字。顺便看先后两次会不会把对方刚改的盖掉
- [ ] 正在删除时关窗口（2026-12-29 读代码，没有实测；0.3.8 照旧，不加询问）：现在直接退出，删到一半停在那里。以后：
  - 点叉、Alt+F4 时先问「还在删除」，可以接着删完再关，或停下再关；安装程序请求关闭、注销和关机照旧不拦。
  - 停下以后说得清楚删了哪些、哪些没动。现在只有整个做完才往日志写一行，中途退出什么都不留；移到回收站的能从回收站找回，永久删除的只能重新扫描才看得出少了什么。
  - 删除篮只在内存里，程序一关就没了，和有没有在删无关。要不要留到下次打开，一起定：留的话要重新核对还在不在、有没有变。
- [ ] 删除篮里不是合法 Unicode 的名字：按真实路径（`BasketItem::os_path` / `os_members`）找到并执行，显示的名字相同的两个兄弟也是两项；但占用检测（Restart Manager，按显示的路径）说不出是谁占着这类文件

## 其他

- [x] 官网（`site/`，Astro → GitHub Pages）：中英双语、按系统给出下载按钮、SEO（canonical / hreflang / Open Graph / JSON-LD / sitemap）、给 AI 助手的 `llms.txt` 与 `llms-full.txt`
- [x] 自定义域名 `spaceknife.kaltsit.dev`（Cloudflare 上的 CNAME → `duskxi.github.io`，仅 DNS；GitHub Pages 自定义域名 + 强制 HTTPS）：站点在根路径，`robots.txt` 与 `llms.txt` 在域名根目录
- [ ] 在 Google Search Console / Bing Webmaster Tools 提交 sitemap（需要账号所有者操作）；在 GitHub 账号设置里验证 `kaltsit.dev`（防止子域名被接管）
- [x] 英文界面排版：悬停卡的时间标签、对比图例、对比模式工具栏在 1440 px 下不再截断

- [ ] 插件和工具写的大小，跟「大小单位」设置走（2026-12-30 查出，0.3.8 冻结时没有放进去）。现在有三套说法：界面按设置（`SettingsStore::unit_base()`，没改过时 macOS 和 Linux 的 GNOME 按 1000，其他按 1024）；工具答的 `size_on_disk_text` 和命令行编译时写死，只有 macOS 是 1000（`crates/sk-core/src/fmt.rs` 的 `UNIT_BASE`）；插件 SDK 的 `size()` 只看是不是 Mac，开发者清理 0.4.6 一律按 1024。所以 Mac、Ubuntu 上，或者改过设置时，同一个文件夹插件写 2.9 MB、树图写 3.0 MB，到 GB 差约 7%
  - [ ] 给插件的上下文（`language`、`theme` 旁边）加 `unit_base`（1000 或 1024），设置变了照样通知；SDK 的 `size()` 用它，没有这一项的旧程序照旧猜
  - [ ] 工具答的大小文字也跟设置走。要和上一条进同一版，不然 AI 助手核对数字时会把对的标成「?」
  - [ ] 两个官方插件改用它（开发者清理：`web/core/i18n.js` 的 `size()`、筛选的几档和图上的刻度，共七处）
- [ ] 清理提示看不出便携程序：规则只看路径，便携程序自带的 `node_modules`、`venv` 和自己项目里的分不开，所以两条都答 `review`（0.3.8）。以后规则能看旁边有什么（同时有 `.exe` 和 `.dll`、`icudtl.dat`、`AppRun` 等），就能写明「可能是某某自带的」；判法照开发者清理插件的 `kinds.js`（PROGRAM）和 `look.js`
- [ ] 名字末尾带空格的项（安全审查 65-01 已在 0.3.8 改好，还剩两处）
  - [ ] 65-02：Windows 上让工具扫描末尾是普通空格的文件夹，系统打开时自己去掉空格，扫到的是旁边那个。扫描前用 `win32_trims`（`crates/sk-core/src/ops/trash.rs`）挡一下，答清楚原因
  - [ ] 65-03：两个名字只差末尾的空白时，询问框和删除篮里看着一样，只有大小不同；把末尾的空白标出来
- [ ] 隔离验收的 `warm`：现在固定等 10 秒，改成等先试真的做完再开；没做完的、WebRTC 那一样没试成的，都写出来。Windows 的 Tauri 上红过两次（运行 52758019419 是 1976 毫秒，52843796333 是 1970 毫秒），原因没有查明

- [ ] MFT 快扫：卷根目录下若真有名为「$NTFS 元数据」/「$孤立文件」的文件，会和伪文件夹同名并排显示（合计正确，只是名字重复）；给伪文件夹加后缀避让（Hypothesis 找到的边界情况）

- [ ] 浅色主题（0.3.4 暂定稿，起因是 AppImage 目录审核 AppImage/appimage.github.io#10482）：A2 的浅色模式，默认跟随系统；外框、树图、火焰图、火焰-极坐标图、分支色（`visual.branch.*`）和环形色（`visual.ring.*`）都有浅色值（`design/tokens/themes/light.tokens.json`），类别颜色按主题保存。实现已完成，已随 0.3.4 发布（默认跟随系统）；色值经用户评审之前这一项不算完成
  - [ ] 用户评审浅色色板：深浅对照（原 `tools/preview_design.py`，Python 版已删，需要时再写 Node 版）和实机截图。要问清：当初否决 B「纸本」的理由（暖色和印刷感，还是「浅底加白色表面」本身；若是后者，这一稿同样踩中）；青柠、橙色预设在浅色里变深（#4F6200 军绿、#954104 锈褐）能不能接受；黄色标签在外框里是暗金 #957700、画布上是深色底座上的亮黄 #FFD23F，同一屏两种黄，要不要改成外框也用深色底座加亮色；命令面板的 22% 石墨遮罩把黄、橙块压成芥末黄、焦褐，要不要换成不压暗的遮罩；警告的浅底现在垫在淡黄 `status.warningBase` 上（帮助页「注意」框 #FEF4CA），标题和边线仍是暗金 #845D00
  - [ ] Linux 实测「跟随系统」：GNOME 默认（应为浅色）、GNOME 深色、没有 xdg-desktop-portal 的桌面（如 Xfce）各跑一次 AppImage；实测之前 UNRELEASED 不写 Linux 的具体行为
  - [ ] macOS 实测「跟随系统」：系统设置 › 外观的浅色、深色、自动；红绿灯按钮和系统菜单跟随应用的选择
  - [ ] 帮助页的三张配图按主题出两套（`vite-plugins/help-pictures.ts` 按 `themeName()` 选图源）；在此之前浅色里仍是深色截图。`node tools/demo/screenshots.mjs --theme light` 截浅色
  - [ ] 分支色板在绿色盲下有几对槽位接近（如 4 / 5、8 / 1），两套主题相同（V 待定 1）
- [ ] 深色主题原有的对比度不足（`tools/tests/gen_design.test.mjs` 的 `DARK_SHORT`）：`treemap.time.2` 的名称 4.43、大小行 3.71；分支第 3 档 1、3、5、7 槽的大小行 4.26–4.41；火焰图和火焰-极坐标图点亮的文件夹条（大小行已改用名称的颜色），分支第 3 档 1、3、5、7 槽点亮后的名称 4.31–4.44。另有点阵阈值：代码用亮度 0.18，规格写 0.2。非文字：深色里「其他」和「游戏」的类别色在面板上不到 3:1；本机磁盘「外接盘」的深蓝段在深色卡片上约 2:1
- [ ] 0.3.3 里明确选过「深色」的用户升级后第一次启动：还没有 `theme.json`，窗口先按系统出一次，设置到了才翻成深色（只此一次，之后 `theme.json` 记着）。要消掉得让 main 照 platformdirs 找到后端的 `settings.json` 读 `appearance.theme`（SPACEKNIFE_HOME、Windows 的 LocalAppData、macOS / Linux 的 XDG_CONFIG_HOME 各一套），先不做
- [ ] 扁平配色按主题保存（等 UI-W7-31 ⑤ 的改色实现）：每个元素、每个主题一个设置项 `appearance.flat_<元素>_<主题>`，空为 `treemap.flat.*` 的默认色
- [ ] 导出报告的浅色色板（`crates/sk-core/src/export/formats.rs`）对齐浅色令牌：它的三级灰在底色上只有 4.62:1

## 本机统计页面（2026-10-20 记下；2026-10-21 做成「本机磁盘」页，0.3.3）

一页看全这台机器上的所有盘：没扫描过的盘和扫描过的盘都列出来，并且分清每块盘的类型、接口和速率。入口：开始页右栏最上面的「本机磁盘」摘要卡片和命令面板「本机磁盘」；不自动弹出、不自动刷新。页面是仪表盘：汇总数字、容量构成、发现清单、每块盘的环形计量和链路计量、卷的快照增长折线（UI-SPEC W9）。文档：`disks.md`。

- [x] 盘的范围：没扫描过的盘列出系统能给的数据（容量、已用、可用、文件系统、卷标）；扫描过的盘再加上扫描得出的数据，比如最近一次扫描或快照的时间、文件数、类别分布、最大的文件夹
- [x] 介质类型：SSD / HDD / U 盘 / SD 卡 / 网络盘 / 虚拟盘
- [x] 接口和速率：SATA（1.5 / 3 / 6 Gb/s）、PCIe / NVMe（代数和通道数，例如 Gen4 x4）、USB（5 / 10 / 20 Gb/s 等）、SAS 等；尽量同时给出当前协商的速率和设备支持的最高速率
- [x] 物理盘与分区 / 卷的对应关系（一块盘上有几个卷，一个卷跨几块盘）
- [x] 现状（做之前）：`VolumeInfo.media` 已经能分出 `nvme_ssd` / `sata_ssd` / `hdd` / `usb_*` 等（启动页卡片和限速在用），但还没有接口代数、速率，也没有物理盘与卷的对应
- [x] 数据来源都不需要管理员权限（Windows 上 ATA IDENTIFY、NVMe Identify 也能用不带读权限的句柄经 `IOCTL_STORAGE_QUERY_PROPERTY` 取到；PCIe 链路来自 CfgMgr 的 `DEVPKEY_PciDevice_*Link*`；USB 速率来自集线器的连接查询）。调研时列的候选：可能的来源：Windows 用 `IOCTL_STORAGE_QUERY_PROPERTY`、`MSFT_PhysicalDisk`（BusType / MediaType）、PCI 设备属性（当前链路速度和宽度）；Linux 用 `/sys/block/*/queue/rotational`、`/sys/class/nvme`、`/sys/bus/pci/devices/*/current_link_speed` 和 `current_link_width`、`/sys/class/ata_link/*/sata_spd`；macOS 用 IOKit 或 `system_profiler`
- [x] 协议：`machine.disks`（`spaceknife_protocol.machine`），前端只负责显示
- [x] 界面：单独的标签页（`pages/MachinePage.tsx`），每块盘一张卡片，盘上的卷按盘上顺序；链路比盘能跑的慢时用一行说明（不弹窗）
- [ ] macOS 只用记录的数据形状测过（`system_profiler` 的键名随系统版本变化，比如 macOS 15 的 `SPUSBHostDataType`）：在真机上核对 NVMe / SATA / USB 链路
- [x] 磁盘自己的记录（0.3.3）：Windows 不提权读 NVMe 健康日志 / ATA 设备统计日志；Linux 点「用管理员权限读取…」后由提权助手读（NVMe 管理命令、SG_IO 的 ATA 直通）；macOS 经 IOKit 的 NVMe SMART 接口读 NVMe 盘（不提权）只到 0.3.4，见下一项
- [ ] macOS 的 NVMe 健康记录移植到 Rust（0.3.6 之后的版本；2026-11-12 定：不进 0.3.6）：0.3.5 的 `sk_core::disks::mac_smart` 是空壳（IOKit 的 NVMe SMART user client 那段 FFI 没有移植），Mac 上「本机磁盘」读不到 NVMe 盘自己的记录（累计读写、温度、通电时间、剩余寿命），0.3.5 和 0.3.6 的发布说明都写进了已知限制。移植后在 Intel Mac 上实测（见下一项）
- [ ] macOS 的 NVMe SMART 在 Intel Mac 上实测（0.3.4 的 `disks/mac_smart.py` 没在真机上跑过；Rust 版移植之后一起测）：数值和 smartctl / DriveDx 对一下；另一个程序（Stats、DriveDx）占着接口时安静地读不到；连读约 20 次看有没有泄漏；正式签名（Developer ID、hardened runtime、不加 disable-library-validation）的包里也读得到。有机会在 Apple 芯片的 Mac 上跑一次
- [ ] macOS 的 SATA 盘（iMac 2019 的机械盘 / Fusion Drive）：`ATASMARTLib` 的接口还没调研（要不要 root、读得到什么）
- [ ] Linux 的 deb / rpm 在真机桌面上走一遍：polkit 密码框、以 root 跑 `spaceknife-cli helper`；可以随包附带一个 polkit 策略文件（`org.freedesktop.policykit.exec.path` 指向 `/usr/bin/spaceknife-cli`（deb）/ `/opt/SpaceKnife/spaceknife-cli`（rpm）），让密码框写清楚要做什么（现在是 pkexec 的通用说明）
- [ ] Linux 上 SATA 盘只有当前速率（设备支持的最高速率要 IDENTIFY，需要 root）：提权助手读健康记录时已经拿到 IDENTIFY，可以顺带补上
- [ ] Windows 把 USB 3.2 Gen 2×2 报告成 10 Gb/s：`IOCTL_USB_GET_NODE_CONNECTION_SUPERSPEEDPLUS_INFORMATION` 能分出 20 Gb/s

## 可视化组件（2026-10-19）

契约见 [docs/visuals.md](docs/visuals.md)，界面需求见 [docs/UI-SPEC.md](docs/UI-SPEC.md) 的 V 节。

- [x] 可替换的可视化：后端引擎注册表与行契约检查（`layout/registry.py`、`layout/contract.py`），前端组件注册表与一致性测试（`visual/registry.ts`、`visual/testing/conformance.ts`）；树图金样逐字节不变
- [x] 火焰图（`flame.v1`，默认根在下，设置「火焰图方向」）和火焰-极坐标图（`polar.v1`）：共用分区引擎，每帧最多 5 万行；分支配色，每种可视化记住自己的配色；工具栏、V / Shift+V、命令面板、设置
- [x] 协议 1.1：能力 `visuals.v1`、`layout.flame.v1`、`layout.polar.v1`，`visual.list`；旧前端只收到树图
- [ ] 端到端检查（在 sandbox 或隐藏桌面里跑，不在用户桌面弹窗）：扫描中切换（持续推送、中心圆和外环呼吸、交叉淡入、缩放根 / 选中 / 历史保持）；监控中的闪烁（沿弧线或条的轮廓、减少动画时的静态角标、落不到行的变化闪中心圆）；聚合放大后切换、隐藏模式、结果列表重新分组；Shift+F10 和右键菜单不遮住目标；极坐标里悬停卡跟随指针；对比视图三种都能切换且色阶作用在文件夹段；分屏各用各的、新分屏复制焦点窗格、重连后保持；只带基础能力的客户端只收到 `drawlist.v1`；不认识的布局回退到树图且不卡住；缩放动画（火焰图横向拉满、火焰-极坐标图展开并收进中心圆，返回时反向）；「新视图默认可视化」和火焰图方向两个设置生效
- [ ] 与旧树图对比手动检查：缩放动画、闪烁、呼吸、悬停卡、右键菜单、分屏（树图的宿主拆分后行为应一致；缩放返回时旧画面的文字现在随画面一起淡出）
- [ ] 无障碍与布局手动检查：Tab 焦点顺序、屏幕阅读器读出「可视化（V）」和各段名称
- [ ] 窄窗口时工具栏的收起顺序：过滤框先压缩，然后是芯片、配色，可视化切换最后（工具栏右侧现在没有收起逻辑，需要 CSS 改动）
- [ ] 截图回归：`tools/demo/screenshots.mjs` 加火焰图和火焰-极坐标图
- [ ] 分支色板（8 色 × 4 档）：设计评审与色盲检查，或换成用户给的色相
- [x] 在 Linux（WSL）上跑全量测试（2026-10-22，带原生扩展：1797 项通过、237 项按平台跳过；真实目录对照 `SPACEKNIFE_TEST_SCAN_ROOT=/` 也通过）
- [ ] 发布说明：旧版本后端读到 `branch`、`flame`、`flame_polar` 或新的设置键时，会判整份设置文件不合法，退回上一次的有效设置（`settings.py` 的校验）；按单项回落的改造另行排期
- [ ] 性能遗留项：隐藏模式仍按全长数组构造尺寸；`_scanning_rows` 仍是 O(N)（树图已改为只算画到的节点的尺寸，不再每次推送重算整列，2026-10-22）
- [ ] `min_element` 有三个默认值：10（设置）、14（`ViewSettings` / `LayoutParams`）、15（令牌），各端阈值口径要统一
- [x] `settings.py` 里 `treemap.fps` 的说明文字提到了第三方产品名，改成不提名的写法（2026-10-20：「动画重绘的频率」）
- [ ] 极坐标里的角标（对比的「新增 / 已删除」、减少动画时的静态变化角标）以锚点为中心画成轴对齐的框，再收进扇区的外接框；在 3 点和 9 点方向附近，宽角标可能越过扇区内沿几个像素。改为沿角平分线摆放并按扇区形状判断放不放得下
- [ ] P2：扫描帧之间按 key 补间；火焰图与火焰-极坐标图之间的变形动画；沿弧线弯曲的文字
- [ ] 插件系统：设计见 [docs/plugins.md](docs/plugins.md)（扩展包、隔离网页里的 JS 插件，WASM 以后再说），用户 2026-12-22 已确认，2026-12-28 补上来源和分发（官方目录、仓库地址安装、收录清单、自填反代）；落地顺序在第 13 节，随 0.3.8 发布，插件系统和 AI 助手插件分开审查，审查通过之前不发布。第 1 步（工具层独立出来）已做。隔离验证的原型在分支 `exp/plugin-isolation`，四个平台都跑过
  - [ ] 0.3.8 发布前（安全审查 2026-12-30）：推上 dev 以后先看 `plugin-isolation.yml` 的两种 Mac，隔离验收还没有在 Mac 上跑过（`plugin_view_macos.rs` 只在 Linux 容器里查过类型）。没过，这一版就让 `can_isolate()` 在 macOS 上答 false，不开放带代码的插件
  - [x] 0.3.8 发布前：正式公钥写进 `signed.rs` 和 `plugins.yml`，安全审查单独看这个提交（2026-12-30）
- [ ] 官方插件的签名以后加一份后量子的（2026-12-30 记下；0.3.8 不做，2029 年之前做）。现在是 Ed25519，量子计算机够大以后会被破：
  - 现在不换：今天的机器差得还远；签名不怕「先存下来，以后再破」，在那之前换掉就行；用着的 `ring` 0.17 没有 ML-DSA，要多带一个库、重新审查。
  - 期限：NIST IR 8547（2026-10 定稿）把 Ed25519 这类签名定为 2030 年后不推荐、2035 年后不许用。
  - 做法：目录文件的 `signatures` 本来就能放多份，程序最多看 8 份，认不得的钥匙名跳过。所以先两份一起签，已经发出去的程序照常用（测试 `a_signature_of_a_kind_nobody_knows_yet` 守着）；新程序再要求两份都对。
  - 要一起改的：发布工作流核对签名时只看第一份（`plugins.yml` 里的 `.signatures[0]`），多签一份以后要按钥匙名找；备用钥匙也要有后量子的一把。
- [ ] `survey`（插件和 MCP 一次问完一个扫描，docs/plugins.md 第 5.9 节）问得太大时，答出算准的部分：写明哪些集合没有找全、哪些表和行不完整、少的是哪一块，插件才好照实说。内存改成跟着结果走，不跟着树走（边走树边汇总，成员不先存下来）。0.3.8 是整个拒绝，给固定的码 `TOO_MANY` 和是哪个集合太多；按真的依赖包的密度，1300 万项远远碰不到
- [ ] 升到 Tauri 2.13（wry 0.58）以后，看看哪些绕过的地方可以删：Linux 上关掉的视图不释放（`plugin_view_linux.rs` 的 `let_go`，wry 0.57.3 已修）；Windows 上主窗口的钩子（`plugin_view_windows.rs` 的 `hold_main`）里，跟着窗口改大小的那一半不再需要，切回来把键盘还给插件的那一半仍要留着。0.3.8 之前不升
- [ ] Windows 上的键盘测试换一种做法（2026-12-30 定，0.3.8 之后做）：现在由另一个程序接进被测程序的输入队列发按键，容易被安全软件当成可疑行为。改成被测的程序自己来：Tauri 在 `probe` 特性里加测试入口（正式版不带），Electron 走主进程的调试口；`back.mjs` 和 `procs.mjs` 的 `mainWindow` 共用一套。换完拿旧外壳对照，以前该红的（审查 41-01、43-02、46-01、47-01）也要红；43-02 在 Electron 上可能抓不到，要先试。方案在安全审查报告第 58 节末尾
- [ ] 浮层第一次盖住插件的面板时，Windows 的 Tauri 版上那一块可能空一下，没有垫上静止画面（只影响好看）。界面取一张画面最多等 0.2 秒（`PluginPanel.vue` 的 `PICTURE_WITHIN_MS`），而每次打开插件后的第一张要 0.15 到 0.2 秒以上，正好卡在线上；后面的只要 20 到 80 毫秒（2026-12-29，隐藏桌面上量）。隔离验收的 `cover` 因此时过时不过。可以试：页面画出来以后先取一张丢掉。0.3.8 不做
- [ ] 没有显卡的 Linux 上，Electron 版画不出图（2026-12-30；0.3.8 只在图的位置写明原因和办法，不改用软件画图）：
  - Chromium 在 Linux 上不再自动退回软件画图，要它就得带 `--enable-unsafe-swiftshader` 启动。它把着色器现场编译成机器码，在所有页面共用的显卡进程里跑，上游说这是很高的安全风险，也基本没人维护了。
  - 不开它，是因为挡不住插件的页面用：给插件的视图设 `webgl: false`，普通画布拿不到了，`OffscreenCanvas` 和 `transferControlToOffscreen` 照样拿得到（Electron 44.9.3 实测）。快慢不是问题，八千个文件跟得上 60 赫兹。
  - 以后可以另写一套二维画布的画法：拿不到 WebGL2 时，三种图和标记层改用它画，不碰显卡进程，也不用开关。代价是两套画法要一直保持一样，块多时会不会慢要先量。
  - 别处不用做：没有显卡的 Windows 会自己改用系统的 WARP，Linux 的 Tauri 版由 WebKit 用 Mesa 软件画。macOS 没有试过；4K 大小的画布没有量。
- [ ] Linux 的 Tauri 版，系统里没有能用的 EGL 时窗口是空的，也不说原因（2026-12-30，在容器里删掉 Mesa 试出来的；不处理）：WebKit 的网页进程一启动就中止（`Could not create default EGL display`），界面没有机会说话。Debian、Ubuntu 上装 WebKitGTK 会一并带上 Mesa，一般碰不到。真有人碰到时，可以由外壳发现主界面的网页进程没了，用系统对话框说明
