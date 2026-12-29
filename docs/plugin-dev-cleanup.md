# 官方插件：开发者清理

`plugins/spaceknife.dev-cleanup/`，随 0.3.8 发布，默认不装。它按项目列出能重新生成的文件夹（`target`、`node_modules`、虚拟环境等），用户勾选以后放进删除篮。它不能删除，不能联网，读不到文件内容。

这份文档给两种人看：审查它的会话（第 1–6 节），和想照着它写插件的作者（第 9 节）。

## 0. 几条原则

- **只提供信息和建议，不替用户做决定，也不担保。** 文字写「能重新生成」和要付出的代价，不写「安全」「放心删」；测试检查源码里没有这些词。内置规则的说明里有「删除是安全的」，所以这里不直接引用规则的文字。
- **靠证据认，不靠名字猜。** 名字只用来找，列不列看旁边和里面有什么。
- **默认什么都不勾。** 有「选中半年没动的」按钮，按了才勾，勾了还要再按「放进删除篮」。
- **不插手共用的缓存**：只写位置、大小和官方命令，没有勾选框，不能从这里放进删除篮。

## 1. 认什么、凭什么认

表在 `web/core/kinds.js`，一行一类。「旁边」是同一个上级里直接有，「里面」是这个文件夹里直接有。**旁边有工程文件还不够，里面也要有这个工具留下的东西**：没有的放到「拿不准」（只有工具才用的名字除外，如 `.next`、`.vs`）。

| 类 | 文件夹 | 凭什么 | 核对过 |
|---|---|---|---|
| node_modules | `node_modules` | 旁边有 `package.json`；或里面有 `.package-lock.json`、`.modules.yaml`、`.yarn-integrity`、`.yarn-state.yml` | 名字没有别人用 |
| Rust | `target`，或**任何名字** | 里面有 `.rustc_info.json`（任何名字都行），或叫 `target`、里面有 `CACHEDIR.TAG`；里面**没有别的东西** | 真的产物十几份 |
| Maven、sbt | `target` | 旁边有 `pom.xml`，里面有 `classes`、`test-classes`、`maven-status`、`maven-archiver` 之一；旁边有 `build.sbt`，里面有 `scala-*` 或 `streams` | 凭经验，官方文档没有列 |
| Gradle | `build` | 旁边有 `build.gradle(.kts)`，里面有 `classes`、`test-results`（文档）、`intermediates`（凭经验）之一。`tmp`、`libs`、`reports`、`kotlin` 太常见，不作数 | 一半有文档 |
| Gradle 的缓存 | `.gradle` | 旁边有 `build.gradle(.kts)`、`settings.gradle(.kts)` | 文档 |
| CMake | **任何名字** | 里面有 `CMakeCache.txt` 和 `CMakeFiles` | 真的产物 |
| Python 虚拟环境 | **任何名字** | 里面有 `pyvenv.cfg`，**没有别的东西**；旁边有依赖清单 | 真的（venv、uv） |
| tox、nox | `.tox`、`.nox` | 旁边有 `tox.ini`、`noxfile.py`、`pyproject.toml`、`setup.cfg` | |
| Python 字节码 | `__pycache__` | 按名字认，但要在项目里 | |
| 检查和测试工具 | `.mypy_cache`、`.pytest_cache`、`.ruff_cache`、`.parcel-cache`、`.turbo` | 按名字认，但要在项目里 | |
| 前端框架 | `.next`、`.nuxt`、`.svelte-kit`、`.vite`、`.angular`、`.docusaurus` | 旁边有 `package.json` | |
| Nuxt、Nitro | `.output` | 旁边有 `package.json`，里面有 `nitro.json`、`server`、`public` 之一 | 真的产物 |
| .NET | `bin`、`obj` | 旁边有 `*.csproj`、`*.fsproj`、`*.vbproj`，里面有文件夹 `Debug`、`Release`（或者在 `x64` 这种平台名下面），或 `project.assets.json`，**没有别的东西**。自己起名的配置进「拿不准」 | 真的产物（SDK 9） |
| Visual Studio | `.vs` | 旁边有 `*.sln`、`*.slnx`、`*.csproj`、`*.vcxproj`、`CMakeLists.txt`；里面没有手写的 `launch.vs.json`、`tasks.vs.json` | 文档 |
| Unity | `Library` | 旁边同时有 `Assets` 和 `ProjectSettings`，里面有 `ArtifactDB` 或 `ScriptAssemblies` | 凭经验 |
| Unreal | `Intermediate` | 旁边有 `*.uproject`，里面有 `Build`、`ProjectFiles`、`CachedAssetRegistry*`、`ShaderAutogen` 之一 | 凭经验 |
| Unreal 的素材 | `DerivedDataCache` | 旁边有 `*.uproject` | |
| vendor | `vendor` | 旁边有 `composer.json` 并且里面有 `autoload.php`；或旁边有 `go.mod` 并且里面有 `modules.txt` | |
| CocoaPods | `Pods` | 旁边有 `Podfile` 并且里面有 `Manifest.lock` | |
| Swift | `.build` | 旁边有 `Package.swift` | |
| Flutter | `build` | 旁边有 `pubspec.yaml`，里面有 `flutter_assets`（源码）、`.last_build_id`、`*.dill.track.dill`（凭经验）之一 | 一半有源码 |
| Dart 的缓存 | `.dart_tool` | 旁边有 `pubspec.yaml` | 源码 |
| Zig | `.zig-cache`、`zig-cache` | 旁边有 `build.zig` | |

「凭经验」的写漏了，真的产物会进「拿不准」；写得太宽，别人的东西就会被认成产物（第二轮审查的 DC-24 就是）。所以只收不容易和别人重名的，凡是工具建的是文件夹，就要求它是文件夹。

有了证据还要过这几关：

1. **它自己不是一个项目。** 名字普通的（`target`、`build`、`vendor`、任何名字的那几类……），里面直接有 `.git`、`package.json`、`Cargo.toml`、`CMakeLists.txt`、`requirements.txt` 这些标志，就不列。直接在源码文件夹里跑 `cmake .` 时，证据和源码在同一个文件夹里，靠的就是这一条。
2. **里面没有别的东西。** Rust、虚拟环境、.NET 的第一层该有什么是固定的，多出来的（`main.py`、`照片`）写出名字，放到「拿不准」。`target` 里不认识的文件夹再往里看一层：里面有 cargo 自己的标记（`.cargo-lock`、`.fingerprint`、`CACHEDIR.TAG`、`.rustc_info.json`）就算 cargo 的，自定义的 profile、给别的系统编的都有。别的几类第一层什么都可能有，管不了这么严，只查第 3 条。
3. **里面没有别人的项目。** 有 `.git`、`.hg`、`.svn`、`.jj`，或者下一层的文件夹自己有项目标志，放到「拿不准」，写明是哪一个。CMake 的 `_deps`、Swift 的 `checkouts`、`repositories`、Kotlin/JS 的 `build/js`、Nuxt 的 `.output/server` 是工具自己放的，不算，但只限直接在产物下面的那一个：再往里叫 `js` 的是谁的都可能；所以 CMake 和 Swift 的「会丢什么」写着直接改过的依赖。
4. **不在装好的程序里。** `Program Files`、`ProgramData`、`Windows`、`/usr`、`/opt`、`/Applications`，和每个用户的 `AppData`、`Library/Application Support`、`~/.local/share`、`~/.config`、`~/.<程序>`、`.<程序>/extensions`，都不看。
5. **内置规则说不是的就不是。** 先取 `cleanup_candidates`：落在某个程序、游戏、缓存的整个文件夹里的不列（Steam、Unreal 引擎、临时文件夹、`.cargo/registry`……）；名字是规则认得的、规则却没有给出来的也不列（npm 全局、Electron 应用解包的 `node_modules`，或者用户自己写了规则要留着的）。
6. **查得到装过什么。** 虚拟环境旁边没有依赖清单的，放到「拿不准」：删了就生不回来。`node_modules` 没有锁文件但有 `package.json` 的照列，写上提醒。
7. **在一个项目里。** 不在项目里的，Rust、CMake 照列（用户常把产物放到别的盘），虚拟环境和 `node_modules` 放到「拿不准」（可能是 pipx、`uv tool` 装的工具），其余不列。

`/` 分隔路径的系统上，名字按原样比：`Obj` 不是 `obj`。名字里的换行、反斜杠照样是名字的一部分。

### 拿不准的

上面说的那些，加上在项目里、名叫 `node_modules`、`target`、`build`、`dist`、`out`、`.venv`、`venv` 却没有证据的，另放一栏，每一项写着全部理由。`dist` 和 `out` 除非里面有第 1 节的标记，否则永远在这一栏：没有办法从名字和位置分出它是中间产物还是要发布的成品。用户仍然可以勾选它们，「选中半年没动的」不会选到它们。

不在项目里的（用户自己起名叫 `build` 的资料夹）哪里都不列。

## 2. 归到哪个项目，多久没动

- **项目**：往上最近的、直接有项目标志（`.git`、`Cargo.toml`、`package.json`、`*.sln`、`*.uproject`、`ProjectSettings` 等，`kinds.js` 的 `PROJECT`）的文件夹。盘和用户文件夹本身不算，哪怕里面有 `package.json`。产物也不是它自己的项目：Gradle 的 `build`、Composer 的 `vendor` 里常有工具写的 `*.sln`、`*.csproj`，要归到外面那个（审查 DC-62）。它在一个更大的仓库里时，名字写成 `仓库/里面的位置`。
- **git 工作树**：`.git` 是文件而不是文件夹。子模块也是这样，插件读不到文件内容，靠主仓库的 `.git/worktrees` 里有没有同名的来分；分不出来就写「git 工作树或子模块」。
- **三个日期**：源码上次改动（不算产物、版本库自己的数据和里面的其他工作树）；产物上次写入（比源码近时才写）；所在仓库里别处上次写入。
- **没动多久**（筛选、排序和「选中半年没动的」用的）：**三个里取最近的**。「这个项目里最近写过的是哪个文件」不管它是源码还是产物，所以不会因为分错了源码和产物而变旧。只有显示的「源码上次改动」要靠分得对。
- **不知道的永远不算久**：项目里、它的子模块里、所在的仓库里有读不到的文件夹，不管多深，日期就不当真；程序没有答出项目或仓库的那一行，也一样。不拿产物自己的日期顶替。列表下面另写扫描时一共有几个读不到。
- **子模块**：里面的改动算它外面那个项目的；另一个工作树里的不算。
- **快照**：不给「没动多久」的筛选和快捷按钮，日期写成那一天，不写「几个月前」：快照不说是哪天拍的，之后改没改过不知道。
- 日期仍然可能**比实际旧**：文件的修改时间是从备份拷回来的、解压时保留的，而且产物也一起拷了过来。试过改用创建时间，不行：换一块盘拷一次，所有项目都变成刚建的。只运行、从不写文件的程序也看不出在用。

### 不只在这台电脑上的

由云盘程序同步的、在网络盘或云盘上的，项目旁边有标记，展开后写明删了会怎样；勾选以后，下面写着其中有几项「删了，别处也会删」。这一类的「重新生成」照样成立，但在别的设备上也要重新生成，所以要在勾选时就看到，不等程序的询问框。它们不会被挡住，快捷按钮也照样勾，由用户决定。认不出的云盘（Google Drive 的镜像文件夹、MEGA 等，见 places.md 第 2 节）不会标。产物里包着整个同步文件夹的，放到「拿不准」，写明是哪家的。每个文件夹在哪，由程序逐个答（`survey` 每行的 `location`），只看扫描里记着的，不去碰文件，不触发下载。认得出来只是标记，不等于可以删。

## 3. 怎么找

**整个扫描只问一次**：`web/core/ask.js` 把规则表（`kinds.js`、`caches.js`）变成一个 `survey`（[plugins.md](plugins.md) 第 5.9 节），找、核对旁证、归到哪个项目、里面有没有别人的东西、大小、日期，都由程序在 Rust 里算完；`web/core/look.js` 把交回的几张表拼成项目，写成话。原来在插件里逐项问、逐项算，1331 万项要问一千多次、一分半钟（用户 2026-12-28 指出这是个大问题）。

| 集合 | 是什么 |
|---|---|
| `made` | 认出来的产物。每一类的每一组证据是一种认法，按表里的次序第一种算数；`as` 里写着是哪一类的第几组。只要最外层的 |
| `lacking` | 旁边有工程文件，里面却没有工具留下的东西 |
| `unsure` | 名叫 `build`、`dist` 这些，没有证据 |
| `ruled` | 内置规则已经认作一整个程序、游戏、缓存的：里面的都不列。只凭 `build` 这种名字认的不算数 |
| `project`、`repository`、`locked` | 归到最近的哪一个 |
| `around` | 和 `project` 一样，但是名字像产物、又只有 `*.sln` 这类标志的不算。归属会算上文件夹自己，归到自己时改用这一个 |
| `linked`、`main`、`worktree` | `.git` 是文件的；主仓库和它的工作树名单，用来分是工作树还是子模块 |
| `control`、`special` | 版本库自己的、只有工具才用的名字：算日期时不算源码 |
| `guest`、`neighbour` | 产物里的版本库，和直接放在产物下面的项目 |
| `telling` | 哪些产物里有别的项目才说明问题。依赖里全是别人的项目，不算；按认出来的是什么分，不按名字：CMake 的文件夹也可以叫 `vendor`（审查 DC-63） |
| `in_rust`、`in_dotnet` | 产物里多一层的（给别的系统编的，`bin/x64/Debug`），也是工具的 |
| `cache` | 共用的缓存 |

- **没认出来的不挡路**：名叫 `build` 却不是产物的文件夹，里面真的项目照样找得到。里面有认出来的，它自己就不列。
- **规则只管给事实，理由由插件写**：为什么拿不准、要付出什么，都在 `look.js` 和 `kinds.js` 里，换说法不用动程序。
- **每个集合都要有名字可循**（`name`、`has`、`path`）。只写「直接在某处里面」的，程序要拿全部文件夹去试，上百万个就会拒绝。
- 只看一个文件夹时，归属仍然看得到上面的项目和仓库，但它们在范围外面，表里没有它们的行，也就没有日期。缺哪一行，就从最外面的那个起再问一次，只要项目、仓库、工作树这四张表（`AROUND`，审查 DC-61）。主仓库还在更外面时，再列一次它的工作树名单。
- 小于 1 MB 的不看，界面上写明。交回的分几页取全；程序说没给全的，界面上写明。
- 东西太多、程序一次算不完时（plugins.md 第 5.9 节的限制），照实说，请用户单独扫描小一点的文件夹（审查 DC-66）。真的 `node_modules` 里，每 100 项约有 6 个对得上名字，3 个文件夹有项目标志。
- 查的时候能停，停了就没有结果，不会留下查了一半的。
- 单个文件夹里面有读不到的，放到「拿不准」：**没有看成的不当成没有**。

另外还问的：开始时问有哪些扫描、删除篮里有什么、盘还剩多少；一个项目的详情（`web/core/about.js`）只在用户看它的时候才问，每个 2–8 次。

## 4. 会认错的情形

审查时请特别看这些。「多列」是把不该删的当成能重新生成的，「少列」是没找到。

| 情形 | 结果 | 为什么、有没有别的防线 |
|---|---|---|
| 把要留的东西手工放进了 Maven、Gradle、CMake、Flutter、Unity 的产物里 | 多列 | 这几类第一层什么都可能有，看不出来，除非放的是一个项目或版本库。「会丢什么」那一行写着这种可能 |
| 把要留的东西放进了 Rust 的 `target/debug` 这种更深的地方，或虚拟环境的 `Lib`、`share` 里 | 多列 | 只看第一层 |
| 照着工具的样子起了名字：手写的 `build/classes` 旁边正好有 `build.gradle` | 多列 | 看不出来 |
| `vendor`、`Pods` 被提交进了仓库 | 多列 | 读不到 `.gitignore`。说明里写了；git 里提交过的能恢复 |
| 依赖的来源已经没有了（私有源关了、包被撤下） | 列得对，但生不回来 | 看不出来。没有锁文件、没有依赖清单时会提醒 |
| 正在用的：开发服务器正从 `.next`、`node_modules` 里运行 | 多列 | 最近写过的不会被快捷按钮选到；说明里写着会停。Windows 上占用的文件删不掉，Linux、macOS 上删得掉 |
| 真的产物，第一层多了我们不知道的东西，或者少了我们以为该有的 | 进「拿不准」 | 宁可这样。遇到了请告诉我们，加进 `kinds.js` |
| 下载来的压缩包里带着假的标记（`CMakeCache.txt` 和 `CMakeFiles`、`.rustc_info.json`） | 多列 | 里面有项目标志的不列；cargo 的多出别的东西就进「拿不准」；CMake 的会列出来，写着凭什么认的 |
| 文件的修改时间不可信（解压、拷贝、`git checkout` 都会改） | 多久没动不准 | 见第 2 节 |
| 两个项目共用一个 `target`（`CARGO_TARGET_DIR`），或者 `node_modules` 装在上级 | 归到最近的上级 | 共用的 `target` 通常不在项目里，日期用它自己上次写入的 |
| 扫描以后磁盘又变了 | 列的是扫描时的 | 放进删除篮时后端重新核对路径，执行删除之前再核对一次 |
| Rust、虚拟环境、.NET 的产物，第一层有 40 个以上的文件夹或文件 | 进「拿不准」 | 程序最多交回 40 个名字，看不全就不能说没有别的东西 |
| 建在 `lib/venv` 里的虚拟环境 | 少列 | 内置规则把这个位置当成 Python 自带的 `venv` 模块 |
| 硬链接（pnpm、uv） | 腾出来的比写的少 | 这两类的说明里写了 |

## 5. 共用的缓存：命令的依据

表在 `web/core/caches.js`。2026-12-28 逐个对照官方文档：

| 工具 | 写给用户的命令 | 依据 |
|---|---|---|
| Cargo | 没有 | 稳定版没有清理命令；1.88 起自动清理，要下载的 3 个月、能在本机生成的 1 个月：<https://doc.rust-lang.org/cargo/reference/config.html> |
| npm | `npm cache clean --force` | 文档说只有要腾空间时才需要：<https://docs.npmjs.com/cli/v11/commands/npm-cache> |
| pnpm | `pnpm store prune` | 只删没有项目引用的：<https://pnpm.io/cli/store> |
| Yarn | `yarn cache clean`；2 以上另加 `--mirror` | <https://classic.yarnpkg.com/en/docs/cli/cache>、<https://yarnpkg.com/cli/cache/clean> |
| Bun、Deno | `bun pm cache rm`、`deno clean` | <https://bun.sh/docs/cli/pm>、<https://docs.deno.com/runtime/reference/cli/clean/> |
| uv | `uv cache prune`、`uv cache clean` | **明确说不要直接改动这个文件夹**：<https://docs.astral.sh/uv/concepts/cache/> |
| pip | `pip cache purge` | <https://pip.pypa.io/en/stable/cli/pip_cache/> |
| conda | `conda clean --all`（先 `--dry-run`） | <https://docs.conda.io/projects/conda/en/stable/commands/clean.html> |
| Go | `go clean -modcache`、`go clean -cache` | 编译缓存会自动清理：<https://pkg.go.dev/cmd/go> |
| Gradle | 没有 | 自动清理，下载的 30 天、生成的 7 天：<https://docs.gradle.org/current/userguide/directory_layout.html> |
| Maven | 没有 | `dependency:purge-local-repository` 只管当前项目的依赖，不写给用户 |
| NuGet | `dotnet nuget locals all --clear`（先 `--list`） | <https://learn.microsoft.com/en-us/nuget/consume-packages/managing-the-global-packages-and-cache-folders> |
| Homebrew | `brew cleanup --prune=all`（先 `--dry-run`） | 也删已安装软件的旧版本：<https://docs.brew.sh/Manpage> |
| ccache、sccache | `ccache --clear`；sccache 没有 | <https://ccache.dev/manual/latest.html>、<https://github.com/mozilla/sccache> |
| Docker | `docker system df`、`docker system prune` | 默认不动卷：<https://docs.docker.com/reference/cli/docker/system/prune/> |
| WSL | 只有 `wsl --list --verbose` | 官方没有给缩小虚拟盘的办法，并建议不要用 Windows 的工具改动：<https://learn.microsoft.com/en-us/windows/wsl/disk-space> |

没有逐条对照文档的：`pod cache clean --all`（取自内置规则），Xcode 的 Product › Clean Build Folder，`dotnet nuget locals all --list`，Maven「没有清空命令」和 `mvn install` 的那一句（没有查到官方说法，是常识）。

## 6. 最坏会怎样

假设这个插件写错了，或者被一棵特意布置的文件夹骗了：

- **它自己删不掉任何东西**，接口里没有。最坏是删除篮里多出最多 200 项不该删的，每一项都标着是这个插件放的，删之前用户要在程序里确认。
- **放进去的能一次全部取出**（`unstage_own`），用户自己放的不动。
- **用户要做四步才会删**：勾选、按「放进删除篮」、在程序的框里答应（[plugins.md](plugins.md) 第 5.4 节，框里写程序自己查到的事实，插件一次给全，只问一次）、在删除篮里确认删除。插件不会替他勾，也不自己再问一遍；用户说不放，勾着的留着，一项都不进去。再按还会问，先是面板上面的一条。同一样东西说过两次「不放」，或者连着说了几次，程序几分钟内不再问，直接当作不放：写出程序给的理由和怎么办，勾照样留着。
- **快照不能放**：程序只收真的扫描，页面写明要重新扫描。
- **骗它的办法**：下载来的文件夹里可以带着 `CMakeCache.txt` 和 `CMakeFiles`，它就会被列出来，写着凭什么认的；那个文件夹是用户自己下载的。它影响不到别的文件夹：旁边放一个 `Cargo.toml` 或 `build.gradle` 没有用，证据要在那个文件夹里面。能往里面写文件的人，本来就能直接删它。
- **文件名里的话对它没有用**：没有模型，名字只当文字显示；看不见的字符和改变文字方向的字符写成 `\u{…}`。名字不写进提问里。存成 CSV 时，会被表格软件当成公式的格子前面加 `'`。名字中间的分号、制表符、换行后面紧跟着公式字符的，中间也加：德国、法国等地的 Excel 用分号分格，会把后面拆成单独一格，引号拦不住（审查 DC-58）。在那些地方，名字里有分号的仍然会从中间断成几格，只是不会成公式。
- **数据出不去**：没有联网权限，也没有用到存储。CSV 存在哪由用户在系统对话框里选。

## 7. 测试

- `node --test tests/plugins/dev-cleanup/core.test.mjs`：真的扫描引擎扫一棵假项目树（`tree.mjs`），每一类的正例，和这些反例：没有旁证的 `target`、用户自己起名叫 `build` 的资料夹、资料夹里又套着项目、直接在源码里编译的、把虚拟环境建在项目文件夹里的、`build` 里是另一个项目的、没有旁证的 `bin`、`vendor`、`Library`，装好的程序和编辑器扩展里的。先编出 `spaceknife-cli`。
- `node --test tests/plugins/dev-cleanup/ui.test.mjs`：真程序里不容易造出来的几种界面情形。
- `node --test` 跑 `review.test.mjs`、`review-ui.test.mjs`：独立审查的每一条发现一个测试（[plugin-dev-cleanup-review.md](plugin-dev-cleanup-review.md)）。
- 界面测试一份只起一个没有窗口的浏览器，每个页面一个隐身的上下文，同时最多两个，一条测完当场关（`review-page.mjs` 的 `closing`、`closeBrowser`）。每条测试各开一个浏览器的写法，攒到过 313 个进程、14 GB。
- 用户文件夹默认写成 `~`：`core.test.mjs` 有一条把它放在五种范围里比，`run.mjs --in-home` 在真程序里走一遍。
- 从哪一层看进去都一样：`core.test.mjs` 对找到的每一项、它的每一层上级各看一次，名字、日期、归属要和看整个扫描时相同。
- `node tests/plugins/dev-cleanup/run.mjs`：在真的 Electron 和 Tauri 外壳里走一遍，最后核对硬盘上一个文件没少、没有联网请求。
- `ui.test.mjs` 里也有：图表点了只筛不勾，查的时候没有什么可勾的、查完一次列全，查不成能再试，后到的详情不把勾选框顶开。
- `node tests/plugins/dev-cleanup/many.mjs`：大扫描的速度；`run.mjs --many <文件夹>`：同一棵树在真的面板里。

实测（2026-12-29）：造的快照，1331 万项、102 万个文件夹、350 个项目。真的插件页面在无头浏览器里跑，优化版后端，限在 8 个 E 核、最低优先级：

| | 0.3.10，逐项问 | 0.4.1，一次问完 |
|---|---|---|
| 问程序的次数 | 1273 | 8（`survey` 2 次；其余是有哪些扫描、删除篮、第一个项目的详情） |
| 第一个项目出来 | 7.7–8.5 秒 | 4.0–4.2 秒 |
| 全部查完，日期也有 | 89–98 秒 | 4.0–4.2 秒 |
| 程序的处理器时间 | 133–155 秒 | 5.3–5.5 秒 |
| 程序的工作集峰值（打开快照本身约 1357 MB） | 1762–1763 MB | 1453 MB |
| 页面进程的处理器时间 | 23.0–23.3 秒 | 1.3–1.5 秒 |
| 页面进程的内存峰值 | 190–205 MB | 114–116 MB |

旧版量四遍（页面进程的两项两遍），新版三遍。旧版配的是当时的后端（96b411b0），新版是 `survey` 有了上限的（0e1be2b8）：整张问题用到集合 20/32、表 12/16、认法 96/300、名单 84/256、归属和排除 14/24，没有被挡住。

- **停顿**：答复刚到时拼表、画界面原来是一口气做的，电脑忙的时候会超过 50 毫秒，现在分成两口气。3000 个项目、3000 个拿不准，电脑上还在编译别的，重新查十遍：每遍最长的一口气，中间的是 39 毫秒，最大一次 57（分开以前是 63 和 89）。选中半年没动的、换排序、换栏都没有超过 50 的。页面刚打开、还没有内容的时候，三遍里有一次 68。故意卡 120 毫秒，量得到 120。
- **答案一样**：同一次扫描上和 0.3.10 逐项对过，看整个扫描（这份快照 1000 样、造的测试树 58 样）和只看子文件夹（各 41 处）都对了，项目、类别、大小、文件数、凭什么认的、理由、位置、三个日期都一样。只有「源码上次改动是哪个文件」会挑到同一时刻改的另一个文件。范围就是产物自己时旧版认不出来，新版和看整个扫描时一样。
- 旧的近似现在算准了：读不到的文件夹看到底，源码日期不再只在最近的 100 个文件里找。

假项目不能建在系统的临时文件夹里：规则把那里整个当成临时文件，什么都不会列。

## 8. 页面和入口

一份页面，按宽度变（`web/style.css`）。清单里写 `opens = ["tab", "panel"]`：第一次开成主区域的标签页，因为列表是宽表格；用户可以挪到右侧的面板里，程序记住用户上次用的。来回挪不重新载入，勾选和筛选都在。

| 宽度 | 样子 |
|---|---|
| 280 起（右侧面板） | 每个项目几行，点开看详情；图表收在列表上面的「图表」里 |
| 760 起 | 左边筛选，中间表格；图表照样收着，展开是两三列的卡片 |
| 1280 起 | 右边多一栏，图表和项目详情二选一 |
| 1700 起 | 图表和详情各一栏，都看得见 |

**图表**（`web/ui/charts.js`，数在 `web/core/figures.js`）。点图表只改筛选、只看详情，**不会替用户勾**；每个数在列表或图例里都有文字：

- 勾着的占多少：勾着的、列出来没有勾的、盘上别的、空着的；写着还剩多少，把勾着的删掉、清空回收站以后约剩多少（删除篮默认移到回收站，那样还不会空出来：审查 DC-53）。盘有多大、剩多少来自 `describe` 的 `drive`，不用能扫描的权限。剩多少是扫描那一刻的数，扫的是整块盘、又开着实时监控时才跟着变，所以写「程序上次看时还剩」，不写「现在」。这几种不写，只写占这次扫描的百分之几：快照（它带的是拍的那时候的数，不知道是哪天，DC-55）、几块盘一起扫的、根超过 8 个的（DC-54）、问不到的、旧程序。
- 每一类占多少：同一套工具（JavaScript、Rust、Python……）一个色相，同色相里深浅分类别；颜色跟着类别走，筛选以后不变。色相取自程序的占用图，调到相邻的对色觉障碍的人也分得开（用脚本核对过，浅色、深色各一遍）。
- 多久没动：按第 2 节「没动多久」的日期分七段，点一段只看那一段。看快照时不画这一张和下一张：不知道快照是哪天拍的（审查 DC-12、DC-41）。
- 大小和多久没动：一个点一个项目，对数坐标。拖一个框只看框住的；键盘用不了拖框，下面有「只看半年没动、1 GB 以上的」按钮，左边的筛选也能做到同样的事。
- 占得最多的八个项目，按类别叠起来。

图上选的一段、一个框就是普通的筛选（`choose.js` 的 `idle`、`until`、`size`、`most`），列表上面写着筛了什么，各有一个去掉的按钮。

**项目详情**：能重新生成的文件夹（勾选框、凭什么认的、里面最大的几样、看得出来的 Python 版本、CMake 的生成器、.NET 的目标），项目总共多大、各部分多大，源码上次改动是哪个文件，版本库，依赖清单，锁定版本的文件，每一类的代价和重新生成的命令。后到的内容只加在下面，不把勾选框顶开，也不重画已经有的：用户折起、展开过的说明照样。

**重新生成的命令**（`web/core/redo.js`）只在文件名说得清用的是哪个工具时才写：`pnpm-lock.yaml` 或 `node_modules/.modules.yaml` 是 pnpm，`uv.lock` 是 uv，等等；看不出来就不写，不猜。**命令要被人贴进终端，所以别人起的名字只有全是字母、数字、点、横线、下划线，并且不以横线开头时，才写进命令**；不然整条不写。要在哪个文件夹里运行，写在命令外面。页面不能写剪贴板（plugins.md 第 5 节），点一下选中整条，用户自己按 Ctrl+C。

**查找的时候**：列表的位置是骨架，进度条、那一行字和「停下」由程序画（`sk.busy`，plugins.md 第 5.7 节），忙了 0.4 秒还没完才出现。查完一次列全，日期也一起。没有查完之前没有什么可勾的，所以不会有东西在鼠标底下换掉（审查 DC-59、DC-60 说的就是这个）。面板收起来照样接着查。

**看的是哪个扫描**：用户眼前的那个。眼前没有扫描的时候（新的开始页、设置页），刚才看过的还开着就还是它；只有一个开着就直接看；有几个就列出来让用户点；一个也没有，才说明怎么开始。上面的范围里写着这个扫描的名字，因为插件自己占一个标签，占用图不在眼前。用户后来去看了别的扫描，「重新查」和范围里的「整个扫描」仍然是列着的这个；要换，点提示里的「查现在这个」。**范围记着是哪个扫描里的文件夹，不拿路径去比**：用户文件夹默认写成 `~`，扫描的根却照原样写，字面上对不上（审查 DC-37）。

入口由程序来画（[plugins.md](plugins.md) 第 5.3 节），用户能逐个隐藏：

| 位置 | 命令 | 做什么 |
|---|---|---|
| 标题栏 | 不用写 | 打开它 |
| 开始页、扫描完成 | `whole`「找能重新生成的开发文件」 | 看整个扫描 |
| 详情栏、右键菜单 | `selected`「在这里找能重新生成的」 | 只看选中的文件夹；选中的是文件，就看它所在的文件夹；什么都没有选中，详情栏说的是当前文件夹，就看它；选中的刚被删掉，照实说，给一个「看整个扫描」的按钮 |
| 命令面板 | `folder`「看当前文件夹」 | 只看正在看的文件夹。命令名里不写插件名，程序会加上 |

在标签页里点路径，会切到那次扫描的标签去定位；插件的标签留着。

不要 `view.control` 权限：点路径定位用 `sk.view.reveal` 就够。

## 9. 给写插件的人

它是一个不联网的插件的例子，没有依赖，不用打包工具：

| 文件 | 看什么 |
|---|---|
| `plugin.toml` | 只要三样权限，每样写明为什么；一个命令；中英文 |
| `web/index.html` | 页面怎么引入 `/_sk/v1.js` |
| `web/core/ask.js` | 一张规则表怎么变成一次 `survey`：不在循环里逐项问 |
| `web/core/look.js` | 分页取全，把几张表拼成要给人看的东西 |
| `web/core/redo.js` | 把扫描到的名字放进要给人复制的命令里，什么时候可以 |
| `web/core/paths.js` | 路径里的 `~`；名字怎么比 |
| `web/main.js` | 权限被用户关掉、扫描换了、用户从删除篮回来，各怎么办 |
| `web/basket.js` | 往删除篮里放：程序先问用户，插件怎么等、怎么说结果 |
| `web/ui/charts.js` | 不带依赖的图表，用元素画，跟着主题变 |
| `web/ui/dom.js` | 不用 `innerHTML` 建界面 |
| `web/style.css` | 跟着程序的颜色和字体；同一份页面怎么既当面板又当整页 |
