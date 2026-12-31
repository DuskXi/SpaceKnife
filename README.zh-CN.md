<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="96" height="96" alt="SpaceKnife 图标">
</p>

<h1 align="center">SpaceKnife</h1>

<p align="center">
  现代化的跨平台硬盘占用分析工具：用实时树图看清磁盘被什么占满。
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b> · <a href="https://spaceknife.kaltsit.dev/zh/">官网</a> · <a href="https://github.com/DuskXi/SpaceKnife/releases">下载</a> · <a href="UNRELEASED.md#简体中文">即将发布</a>
</p>

<p align="center">
  <a href="https://github.com/DuskXi/SpaceKnife/releases"><img alt="最新版本" src="https://img.shields.io/github/v/release/DuskXi/SpaceKnife?include_prereleases&label=%E7%89%88%E6%9C%AC"></a>
  <a href="https://duskxi.github.io/spaceknife-stats/"><img alt="下载次数" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fduskxi.github.io%2Fspaceknife-stats%2Fdownloads.json&amp;label=%E4%B8%8B%E8%BD%BD"></a>
  <a href="https://github.com/DuskXi/SpaceKnife/stargazers"><img alt="GitHub Star" src="https://img.shields.io/github/stars/DuskXi/SpaceKnife?style=flat&label=Star"></a>
  <a href="https://github.com/DuskXi/SpaceKnife/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/DuskXi/SpaceKnife/ci.yml?branch=main&label=CI"></a>
  <a href="https://github.com/DuskXi/SpaceKnife/commits/dev"><img alt="最近提交" src="https://img.shields.io/github/last-commit/DuskXi/SpaceKnife/dev?label=%E6%9C%80%E8%BF%91%E6%8F%90%E4%BA%A4"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/github/license/DuskXi/SpaceKnife?label=%E8%AE%B8%E5%8F%AF%E8%AF%81"></a>
</p>
<p align="center">
  <img alt="Windows、Linux 与 macOS" src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%2010%2B%20%7C%20Linux%20%7C%20macOS%2014%2B-8B9CFF">
  <img alt="界面：英文与简体中文" src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2-English%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-8B9CFF">
  <a href="https://spaceknife.kaltsit.dev/zh/docs/"><img alt="文档" src="https://img.shields.io/website?url=https%3A%2F%2Fspaceknife.kaltsit.dev%2Fdocs%2F&label=%E6%96%87%E6%A1%A3&up_message=%E5%9C%A8%E7%BA%BF&down_message=%E7%A6%BB%E7%BA%BF"></a>
  <img alt="没有遥测" src="https://img.shields.io/badge/%E9%81%A5%E6%B5%8B-%E6%97%A0-2ea44f">
  <a href="https://github.com/DuskXi/SpaceKnife/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22"><img alt="新手任务" src="https://img.shields.io/github/issues/DuskXi/SpaceKnife/good%20first%20issue?color=7057ff&label=%E6%96%B0%E6%89%8B%E4%BB%BB%E5%8A%A1"></a>
</p>
<p align="center">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-2024%20edition-000000?logo=rust&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white">
  <img alt="Vue 3 与 Nuxt 4" src="https://img.shields.io/badge/Vue%203%20%2B%20Nuxt%204-42B883?logo=vuedotjs&logoColor=white">
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="880" alt="SpaceKnife 演示：在一块 2 TB 的磁盘上悬停查看、放大进入文件夹、切换到火焰图和火焰-极坐标图、过滤大视频、用命令面板搜索、对比两次快照（模拟数据）">
</p>

SpaceKnife 用嵌套树图实时展示每个文件夹、每个文件占了多少空间：块越大，占用越多，一眼就能找到占地方的东西。它支持 NTFS MFT 快速扫描和可限制磁盘负载的并发扫描，扫描后自动保存快照，可以看出两次之间什么变大了、什么是新出现的；删除默认进回收站，可以撤销。界面有简体中文和英文。

> SpaceKnife 受 [SpaceSniffer](http://www.uderzo.it/main_products/space_sniffer/) 启发，是一个独立开发的新项目，与 SpaceSniffer 及其作者没有任何关联。

## 截图

截图里是模拟数据：一个虚构的 2 TB 数据盘（`cargo run -p sk-store --example mock_snapshot` 生成），不是真实的磁盘。

![树图：块的面积就是占用，悬停显示详情](docs/images/treemap.png)

**树图**：块的面积就是占用，嵌套显示每一层文件夹；悬停显示大小、类型和时间，右侧是选中项的详情和最大的子项。

![过滤：只亮出 1 GB 以上的视频](docs/images/filter.png)

**过滤**：`:class:视频;>1gb` 只亮出 1 GB 以上的视频，其余变暗；右侧列出匹配结果，可按大小排序、定位。

![快照对比：与五周前相比，橙色增长、蓝色减少](docs/images/compare.png)

**快照对比**：和五周前的快照相比，橙色是增长、蓝色是减少，新增和已删除的项都有标记；右侧是净增长、增长最多的项和按当前速度估算的可用空间耗尽时间。

![命令面板：按名称搜索整个扫描结果](docs/images/palette.png)

**命令面板**（Ctrl+K）：按名称搜索整个扫描结果（支持拼音首字母），也可以直接执行命令。

## 功能

- **实时树图**：WebGL 渲染，边扫边画；缩放动画、悬停详情、细节层级、小项聚合，可用空间与未知空间也画出来；可分屏开两个视图。
- **三种可视化**：树图、火焰图、火焰-极坐标图，扫描中也能随时切换，每个视图各用各的。
- **快**：Rust 并行遍历目录；Windows 上可读取 NTFS 主文件表（MFT）快速扫描（通过一个只读的提权助手，需要管理员确认）。
- **不拖慢电脑**：扫描可以限制自己造成的磁盘负载（极速 / 均衡 / 安静 / 空闲 / 自定义），别的程序在用磁盘时自动让路。
- **实时监控**：扫描后继续跟踪文件变化（Windows ReadDirectoryChangesW + USN 日志补偿；Linux inotify，额度不够时改为轮询；macOS FSEvents），变化的块会闪烁。
- **过滤语言**：按名称、类型、大小、时间、属性、标签过滤，可以组合；与 SpaceSniffer 的过滤写法兼容并做了扩展（[语法](docs/filter-syntax.md)）；过滤框也可以切换成兼容 Everything 的搜索语法（[语法](docs/filter-syntax-everything.md)）。
- **快照与对比**：扫描后自动保存快照；任意两次对比，或与「现在」对比，只看增长或减少。
- **安全的清理**：右键菜单与删除篮，默认移到回收站，可以撤销；系统和程序目录受保护。
- **导出与命令行**：CSV / JSON / HTML 等模板导出；`spaceknife-cli scan / run / snapshot` 可在终端里用，`spaceknife-cli headless` 可以在浏览器里使用 SpaceKnife。
- **插件**：用你自己的模型的 AI 助手、给开发者用的清理助手，也可以[自己写一个](https://spaceknife.kaltsit.dev/zh/docs/write-a-plugin/)。每项权限单独一个开关；插件都删除不了任何东西，也读不到文件内容（[插件](https://spaceknife.kaltsit.dev/zh/docs/plugins/)）。
- **AI 助手（MCP）**：支持 MCP 的 AI 助手（Claude、Cursor、VS Code 等）可以扫描、查看空间去了哪里、找出能清理的东西；连到应用时还能替你把项放进删除篮，但删除不了任何东西（[AI 助手](https://spaceknife.kaltsit.dev/zh/docs/ai-assistants/)）。
- **双语界面**：简体中文与英文，默认跟随系统语言，设置里即时切换。

## 下载

安装包在 [Releases](https://github.com/DuskXi/SpaceKnife/releases)（目前是预发布版）；最新版本的主要安装包也可以从[官网](https://spaceknife.kaltsit.dev/zh/#download)下载，经 Cloudflare 提供，在从 GitHub 下载很慢的地方（比如国内）通常快得多。各系统的文件：

| 系统 | 文件 |
|---|---|
| Windows 10+ x64 | `SpaceKnife-<版本>-Setup-x64.exe`（可装给当前用户或所有用户；缺少 WebView2 Runtime 时会装上它；还没有代码签名，第一次运行时 SmartScreen 会提示「未知发布者」，点「更多信息 › 仍要运行」） |
| Ubuntu 22.04+ / Debian 12+ | `spaceknife_<版本>_amd64.deb`（需要 WebKitGTK 4.1，apt 会装上） |
| RHEL 9+ / Fedora 系 | `spaceknife-<版本>.x86_64.rpm` |
| 其他 Linux x64 | `SpaceKnife-<版本>-x86_64.AppImage`（需要 FUSE 2，或加 `--appimage-extract-and-run` 运行） |
| Windows 10+ x64 便携版 | `SpaceKnife-<版本>-win-x64-portable.zip`（免安装：解压到任意位置，运行 `SpaceKnife.exe`；快照和设置都存在旁边的 `data` 文件夹里；需要 WebView2 Runtime，Windows 11 自带；解压后第一次启动会慢几秒，Windows 要先检查这些新文件） |
| Linux x64 / arm64 便携版，小巧的一种 | `SpaceKnife-<版本>-linux-<x64 或 arm64>-tauri.tar.gz`（解压后运行 `./spaceknife`，不需要 FUSE；数据存在旁边的 `data` 文件夹里；用系统的 WebKitGTK 4.1，所以不适用于 RHEL 9） |
| Linux x64 / arm64 便携版，任意发行版 | `SpaceKnife-<版本>-linux-<x64 或 arm64>-portable.tar.gz`（同样用法，自带引擎（Electron），RHEL 9 上也能用；和 0.3.4 的 Linux 便携版同名） |
| ARM 版 Windows 11 便携版 | `SpaceKnife-<版本>-win-arm64-portable.zip`（为 arm64 构建的 Windows 便携版；安装包只有 x64） |
| macOS 14+，Apple Silicon | `SpaceKnife-<版本>-mac-arm64.dmg`（预览版：还没经过苹果公证，见下文） |
| macOS 14+，Intel | `SpaceKnife-<版本>-mac-x64.dmg`（预览版：还没经过苹果公证，见下文） |
| macOS 14+ 便携版 | `SpaceKnife-<版本>-mac-<arm64 或 x64>-portable.zip`（解压到任意位置，打开 `SpaceKnife.app`；数据存在旁边的 `data` 文件夹里；第一次打开同样要按下文放行一次） |

每个版本都附带 `SHA256SUMS.txt` 以及 `SHA256SUMS-portable-…`、`SHA256SUMS-tauri-linux-…`、`SHA256SUMS-mac-…` 校验清单。每个安装包都在应用旁边带上命令行程序 `spaceknife-cli`。各个版本的窗口都一样：多数下载用系统的网页视图（WebView2、WebKit、WebKitGTK）绘制，体积很小；rpm、AppImage 和便携版 `…-linux-<架构>-portable.tar.gz` 自带引擎（Electron），因为 RHEL 9 没有 WebKitGTK 4.1。

> **从 0.3.4 升级：** 发布文件沿用 0.3.4 的名字，0.3.4 的更新检查能找到最新的版本，像平常的更新一样装上：Windows 安装版（把新版本装在 0.3.4 原来的位置，快捷方式不变，应用列表里只有一项）、便携版和 AppImage 用「无缝更新」；dmg、deb 和 rpm 打开磁盘映像或安装包。设置、文件类别、标签和快照都保留，0.3.x 存的快照照样能打开。每种安装方式有什么变化：[从 0.3.4 升级](https://spaceknife.kaltsit.dev/zh/docs/install/#从-034-升级)。

从 0.3.1 起，SpaceKnife 每天最多检查一次本仓库的发布（不发送任何关于你或你的文件的信息）。小版本只在右上角显示徽章；版本跨度更大时还会显示更新概要。新版本在后台下载，并按发布里的校验和核对。从 0.3.3 起，更新卡片提供两种安装方式：「无缝更新」（Windows 安装版、便携版和 AppImage）换上新版本并重新打开 SpaceKnife，经典方式打开安装程序、磁盘映像或安装包（或者显示下载的文件，由你自己替换）；「跳过 0.4.x」让整个系列不再提示。SpaceKnife 从不自己安装更新：只有你点了才会开始。可以在「设置 › 关于与更新」里关掉检查。

### macOS：第一次打开

macOS 版还没有经过苹果公证，第一次打开会被系统拦下，需要手动放行一次：

1. 打开 dmg，把 SpaceKnife 拖进「应用程序」。
2. 打开 SpaceKnife，系统提示无法验证它是否包含恶意软件，点「完成」。
3. 打开「系统设置 › 隐私与安全性」，往下找到 SpaceKnife 已被阻止的提示，点「仍要打开」，再点一次「仍要打开」并输入密码。

之后就能正常打开；安装新版本后需要再放行一次。macOS 14 上也可以在「应用程序」里右键 SpaceKnife 选「打开」。习惯用终端的话：`xattr -dr com.apple.quarantine /Applications/SpaceKnife.app`。

想不被逐个文件夹的授权提示打断、扫到所有位置，给 SpaceKnife 开「完全磁盘访问权限」（系统设置 › 隐私与安全性 › 完全磁盘访问权限 › +），然后重新打开它。不开的话，邮件、信息等受保护的位置计入未知空间。更新版本后，在这个列表里把 SpaceKnife 关掉再打开一次。

## 觉得好用？点个 Star

如果 SpaceKnife 帮你找回了磁盘空间，欢迎点一下页面顶部的 ⭐ Star。只要点一下，却是别人发现这个项目的主要途径：Star 数是 GitHub 排名和推荐仓库的重要依据。它也让我们知道这件事值得继续做下去。

也可以这样参与：在 [Issues](https://github.com/DuskXi/SpaceKnife/issues) 里报告问题、提建议，在 [Discussions](https://github.com/DuskXi/SpaceKnife/discussions) 里提问和交流，认领一个[新手任务](https://github.com/DuskXi/SpaceKnife/labels/good%20first%20issue)（见 [CONTRIBUTING.md](CONTRIBUTING.md)），或者推荐给硬盘快满了的朋友。

## 文档

- 计划：[docs/PLAN.md](docs/PLAN.md)
- UI 需求规格（512 条）：[docs/UI-SPEC.md](docs/UI-SPEC.md)
- 协议：[docs/protocol.md](docs/protocol.md)
- 可视化（引擎、线上布局、前端组件）：[docs/visuals.md](docs/visuals.md)
- 过滤语法（SKF 1）：[docs/filter-syntax.md](docs/filter-syntax.md)；兼容 Everything 的语法：[docs/filter-syntax-everything.md](docs/filter-syntax-everything.md)
- 设计 token 与图标：[design/README.md](design/README.md)
- 打包与发布（安装包、便携版、Tauri 与 Electron 两个外壳、更新）：[docs/packaging.md](docs/packaging.md)

## 开发环境

需要 [rustup](https://rustup.rs/)（第一次在仓库里运行 cargo 时，它会装上 `rust-toolchain.toml` 固定的 Rust 版本，edition 2024；CI 用的是同一个）、Node.js 24 和 pnpm 10。Linux 上 Tauri 还需要系统 WebView 和几个库：

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev patchelf
```

构建并测试 Rust 工作区（`cargo build` 构建 `crates/` 下的 crate；加 `--workspace` 还包括 `apps/desktop/src-tauri` 里的 Tauri 应用）：

```bash
cargo build
```

```bash
cargo test --workspace
```

启动应用窗口（后端在应用进程内运行）：

```bash
cd apps/desktop && pnpm install && pnpm tauri dev
```

同一套界面也跑在 Electron 外壳里（`apps/electron-shell`：RHEL 9 没有 WebKitGTK 4.1，rpm、AppImage 和自带引擎的 Linux 便携版用它）。它以 `spaceknife-cli serve` 为后端，加载构建好的界面：

```bash
cargo build -p sk-server --bin spaceknife-cli && pnpm -C apps/desktop generate && pnpm -C apps/electron-shell install && pnpm -C apps/electron-shell dev
```

在 `apps/desktop` 里打 Tauri 的安装包（`pnpm bundle`：Windows 上是 NSIS，Linux 上是 AppImage / deb / rpm，macOS 上是 app / dmg）和便携版（`pnpm bundle:portable`，在 `pnpm bundle` 之后）；Electron 外壳的安装包是 `pnpm -C apps/electron-shell package`（发布时各用哪一个，见 [docs/packaging.md](docs/packaging.md)）：

```bash
pnpm bundle && pnpm bundle:portable
```

命令行程序是 `spaceknife-cli`。`serve` 启动后在 stdout 打印一行 `ready` JSON（含 WebSocket 地址和开发用 token），日志输出到 stderr：

```bash
cargo run -p sk-server --bin spaceknife-cli -- serve
```

在终端里直接扫描（并行硬扫描，完成后自动保存快照）：

```bash
cargo run --release -p sk-server --bin spaceknife-cli -- scan "C:\Program Files"
```

加 `--profile` 可以看耗时分解：列目录线程有多忙（系统调用），主线程把结果合并进树用了多久。环境变量 `SPACEKNIFE_SCAN_THREADS` 设定列目录线程数（命令行和应用都认），用来对比。

```bash
cargo run -p sk-server --bin spaceknife-cli -- snapshot list
```

`spaceknife-cli headless [--listen <地址>]` 不开窗口，把界面提供给浏览器。

`spaceknife-cli mcp` 通过 MCP 把 SpaceKnife 提供给 AI 助手（stdio，由助手启动）。应用运行时也可以提供 MCP，只在本机、要带令牌：「设置 › 高级 › AI 助手（MCP）」，默认关（[AI 助手](https://spaceknife.kaltsit.dev/zh/docs/ai-assistants/)）。

环境变量 `SPACEKNIFE_HOME` 可以把快照等数据放到指定目录（测试和体验环境用它与真实数据隔离）。

README 的截图用模拟数据离屏生成，不显示窗口、不读真实磁盘（`--home` 用一个中性的空目录）：

```bash
node tools/demo/screenshots.mjs --home <空目录> --out docs/images --lang both
```

演示动画（`docs/images/demo*.gif` / `.mp4`）用同样的方式录制，需要 ffmpeg：

```bash
node tools/demo/screenshots.mjs --home <空目录> --out docs/images --lang both --video
```

官网在 `site/`（Astro，推送到 `main` 后由 GitHub Actions 发布到 GitHub Pages）：

```bash
pnpm -C site install
```

```bash
pnpm -C site dev
```

提交前的检查（与 CI 一致）：

```bash
cargo fmt --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

```bash
node tools/gen_design.mjs --check && node --test "tools/tests/*.test.mjs"
```

```bash
cd apps/desktop && pnpm typecheck && pnpm test
```

```bash
cd apps/electron-shell && pnpm typecheck && pnpm test
```

`cargo test --workspace` 还会回放对等关卡（`tests/parity`）：Rust 后端经协议给出的回答，和 0.3.4 的 Python 后端对同样场景的回答比较。更多见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)。安装包里附带的第三方许可证在随应用一起装好的 `licenses` 文件夹里（Electron 版在 `resources/licenses`；见 [docs/packaging.md](docs/packaging.md)）。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `crates/sk-protocol` | 协议 v1：消息类型、二进制帧编解码、JSON Schema 与生成的 TypeScript（`cargo run -p sk-protocol --bin gen-ts`） |
| `crates/sk-native` | 原生扫描：并行目录遍历、MFT 解析 |
| `crates/sk-store` | 列式文件树存储与快照 |
| `crates/sk-identify` | 从开头和结尾的字节判断文件是什么：格式签名与 Google Magika 的模型（Apache-2.0） |
| `crates/sk-core` | 扫描、过滤引擎、布局、视图、监控、导出、文件操作、设置、更新 |
| `crates/sk-server` | WebSocket 服务与命令行 `spaceknife-cli`（scan、run、snapshot、serve、headless、mcp）、MCP 服务器 |
| `design/tokens`、`design/icons` | 设计 token 与图标源文件；`design/build` 是生成物 |
| `apps/desktop` | 桌面应用：Tauri 2（`src-tauri`）加 Nuxt 4 / Vue 3 界面（`app`）；安装包与便携版 |
| `apps/electron-shell` | Tauri 跑不了的地方用的 Electron 外壳（主进程和 preload；界面就是 `apps/desktop` 的） |
| `packaging` | 安装包的测试（冒烟、无头模式、更新，包括从 0.3.4 更新）和 Windows 的控制台启动器 `SpaceKnife.com` |
| `tests/parity` | 对等关卡：同一批协议场景分别跑在 0.3.4 的后端和 Rust 后端上 |
| `site` | 官网（Astro，GitHub Pages） |
| `tools` | 代码生成与开发工具（设计 token：`gen_design.mjs`；发布：`release.mjs`；截图：`demo/screenshots.mjs`） |
