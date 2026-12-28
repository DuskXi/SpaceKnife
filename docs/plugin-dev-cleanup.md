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

- **项目**：往上最近的、直接有项目标志（`.git`、`Cargo.toml`、`package.json`、`*.sln`、`*.uproject`、`ProjectSettings` 等，`kinds.js` 的 `PROJECT`）的文件夹。盘和用户文件夹本身不算，哪怕里面有 `package.json`。它在一个更大的仓库里时，名字写成 `仓库/里面的位置`。
- **git 工作树**：`.git` 是文件而不是文件夹。子模块也是这样，插件读不到文件内容，靠主仓库的 `.git/worktrees` 里有没有同名的来分；分不出来就写「git 工作树或子模块」。
- **三个日期**：源码上次改动（不算产物、版本库自己的数据和里面的其他工作树）；产物上次写入（比源码近时才写）；所在仓库里别处上次写入。
- **没动多久**（筛选、排序和「选中半年没动的」用的）：**三个里取最近的**。做法是先问「这个项目里最近写过的是哪个文件」，不管它是源码还是产物，所以它不会因为分错了源码和产物而变旧。只有显示的「源码上次改动」要靠分得对。
- **不知道的永远不算久**：日期没查到、查到一半停了、直接放着的文件夹里有读不到的。更深处读不到的查不出是哪几个，列表下面写明扫描时有几个读不到。
- **快照**：不给「没动多久」的筛选和快捷按钮，日期写成那一天，不写「几个月前」：快照不说是哪天拍的，之后改没改过不知道。
- 日期仍然可能**比实际旧**：文件的修改时间是从备份拷回来的、解压时保留的，而且产物也一起拷了过来。试过改用创建时间，不行：换一块盘拷一次，所有项目都变成刚建的。只运行、从不写文件的程序也看不出在用。

### 不只在这台电脑上的

由云盘程序同步的、在网络盘或云盘上的，项目旁边有标记，展开后写明删了会怎样；勾选以后，下面写着其中有几项「删了，别处也会删」。这一类的「重新生成」照样成立，但在别的设备上也要重新生成，所以要在勾选时就看到，不等程序的询问框。它们不会被挡住，快捷按钮也照样勾，由用户决定。认不出的云盘（Google Drive 的镜像文件夹、MEGA 等，见 places.md 第 2 节）不会标。产物里包着整个同步文件夹的，放到「拿不准」，写明是哪家的。没有查成的，下面写明「没有标记的也可能是」。

还差一种，Linux、macOS 开放之前要看：选了跨文件系统扫描时，本机的根下面可以挂着网络盘，根上看不出来，那上面的项目不会标（读代码看到的，没有试）。

## 3. 怎么找

`web/core/look.js`，只用 `find`、`list_children`、`cleanup_candidates`、`describe`、`list_scans` 五个只读的工具。分四步，页面上也这样写：

1. **找文件夹**：搜五次（名字和里面有什么、`.csproj` 这类标志文件、版本库、内置规则、共用缓存），不逐个文件夹走；小于 1 MB 的不看，界面上写明。内置规则从大到小一页一页取，核对到多小就取到多小。
2. **核对旁证**：每个可能的，取一次上级的列表，需要时再取一次它自己的；同一个文件夹只取一次。搜索只给最外层的一个，所以名叫 `build` 却不是产物的文件夹，还要再搜它们里面，攒一轮合成一次搜。名字普通的要看它的下一层有没有项目标志，也是攒着一起问。
3. **认项目**：归到哪个项目；问扫描的根是不是在网络盘上、由云盘同步，或者里面有同步文件夹（`describe` 的 `location`，[places.md](places.md)）。都不是就不再问；里面有的，顺着项目的路径往下问到分得清为止。
4. **查日期**（`web/core/dates.js`）：每个项目问一次最近写过的 100 个文件，筛选、排序和图表用的「没动多久」就有了。多数时候源码上次改动也在这 100 个里；全是刚生成的，才在用户看到那一行时再问两三次；存成 CSV 之前把缺的补齐，写着补到第几个，可以不等；没有查的那一格写「没有查」。

**每次 `find` 都把整个扫描算一遍**，给了 `path` 也一样，用全部的核。所以：

- 次数不能跟着项目的个数涨。只有查日期是每个项目一次，而且每次的问法一字不差：程序记得住最近几种名字匹配的结果，一次从 4–5 处理器秒降到 0.25。带路径的正则记不住，只在攒着问的时候用。
- 会算全盘的查询（`find`、`cleanup_candidates`）同时最多两个，200 万项以上的扫描里一个（`web/core/reader.js`）。
- 查完就停，不再问。重新查、换扫描、按停止、关掉面板时，没发出去的不发，正在跑的取消。面板收起、切到别的标签时接着查：程序替插件算的只用四分之一的核、低优先级（plugins.md 第 5 节），用户回来就有结果。

**找到一个就出一个，出来的不会再撤回。** 大的先核对；一个文件夹在另一个可能的文件夹里面时，等外面的有了结果、也搜过里面了才看它，所以不会先列出里面的、后来发现整个外面才是产物。拿不准的要等全部核对完才放出来，因为要看它里面有没有认出来的。随时可以停，找到的留着，没有查日期的写「看不出来」，不算很久没动。

一个项目的详情（`web/core/about.js`）只在用户看它的时候才问，每个 2–8 次调用，和查找分开，所以停了以后也能看。

单个文件夹取不到（刚被删掉）的跳过，下面写明有几处没有看成；**没有看成的不当成没有**：里面有什么没看成、有没有别的项目没查成的，放到「拿不准」；整个查不下去时，其余还在问的一起停。

每种搜索最多看 4000 个，一个文件夹最多看 4000 项，没看全会写明，没看全的文件夹不算认出来。实测数字见第 7 节。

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
| 一个文件夹里直接有 4000 个以上的项 | 进「拿不准」；是上级时可能归错项目 | 只看按名字排的前 4000 项，页面写明没看全 |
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
- **文件名里的话对它没有用**：没有模型，名字只当文字显示；看不见的字符和改变文字方向的字符写成 `\u{…}`。写进查询之前逐个字符转义。存成 CSV 时，会被表格软件当成公式的格子前面加 `'`；名字里有 `;` 的，在用分号分列的 Excel 里可能从中间断开，这个没有挡。
- **数据出不去**：没有联网权限，也没有用到存储。CSV 存在哪由用户在系统对话框里选。

## 7. 测试

- `node --test tests/plugins/dev-cleanup/core.test.mjs`：真的扫描引擎扫一棵假项目树（`tree.mjs`），每一类的正例，和这些反例：没有旁证的 `target`、用户自己起名叫 `build` 的资料夹、资料夹里又套着项目、直接在源码里编译的、把虚拟环境建在项目文件夹里的、`build` 里是另一个项目的、没有旁证的 `bin`、`vendor`、`Library`，装好的程序和编辑器扩展里的。先编出 `spaceknife-cli`。
- `node --test tests/plugins/dev-cleanup/ui.test.mjs`：真程序里不容易造出来的几种界面情形。
- `node --test` 跑 `review.test.mjs`、`review-ui.test.mjs`：独立审查的每一条发现一个测试（[plugin-dev-cleanup-review.md](plugin-dev-cleanup-review.md)）。
- 用户文件夹默认写成 `~`：`core.test.mjs` 有一条把它放在五种范围里比，`run.mjs --in-home` 在真程序里走一遍。
- `node tests/plugins/dev-cleanup/run.mjs`：在真的 Electron 和 Tauri 外壳里走一遍，最后核对硬盘上一个文件没少、没有联网请求。
- `ui.test.mjs` 里也有：图表点了只筛不勾，边找边勾，停下以后都还在，后到的内容不把勾选框顶开。
- `node tests/plugins/dev-cleanup/many.mjs`：大扫描的速度；`run.mjs --many <文件夹>`：同一棵树在真的面板里。

实测（2026-12-28，优化版后端）：

- 300 个项目，三分之一是 CMake 的，产物都比源码新（日期问得最多的情形）：查找约 1 秒、515 次调用，日期 1.5 秒、599 次调用。面板里有每秒 30 次调用的限速：0.7 秒出第一批，约 17 秒列全，36 秒日期查齐，期间主界面照常有应答，随时能停。
- 一块真的盘，136 万项、13 万个文件夹：查找约 5 秒、289 次调用，日期 1 秒，单次最慢 3 秒（找共用缓存的那一次）。
- 独立审查量过 2500 个项目：约 84 秒列出来，日期还要更久，「选中半年没动的」要等日期查齐才能按。

- 一块 321 万项、32 万个文件夹的真盘，59 个项目：在面板的限速下 1.8 秒出第一个，9.8 秒列全，12.6 秒查完日期。
- **上千万项**：造的快照，1331 万项、102 万个文件夹、400 个项目，限制在 8 个 E 核、最低优先级，按面板的限速问（0.3.2）：39 秒列全，用 36 处理器秒；79 秒查完日期，一共 124 处理器秒，最多同时占 4.8 个核，停下以后是 0。0.3.1 在同样条件下 80 秒用掉 361 处理器秒，还没开始查日期。剩下的大头是每个项目一次日期（88 处理器秒）：等 `describe` 给出里面最近一次改动，这一项几乎可以省掉。

大扫描里怎么写查询才快，量出来的：

- **名字条件合成一条固定的正则**（`paths.js` 的 `named`）：每个 `wfn:` 都要把全部名字读一遍，程序只记得最近 16 种。
- **每多一个路径条件，全盘的路径就多读一遍。** 找共用缓存原来是 45 个 `endwith:`，一次 5–8 秒；合成一条 `regex:path:"…(?:一|二|三)$"` 以后 0.1 秒。在很多文件夹里再搜也一样，合成一条。一条查询最长 8192 个字符，所以按长度分批，不按个数（审查 DC-39）。
- 不要用带通配符的路径（`build/*/package.json`）：在 136 万项的盘上一次要 5 秒。按文件名查，层数自己数。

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

- 勾着的占多少：勾着的、列出来没有勾的、这次扫描里别的。没有写盘还剩多少空间：那要能扫描的权限，为一个数字不要。
- 每一类占多少：同一套工具（JavaScript、Rust、Python……）一个色相，同色相里深浅分类别；颜色跟着类别走，筛选以后不变。色相取自程序的占用图，调到相邻的对色觉障碍的人也分得开（用脚本核对过，浅色、深色各一遍）。
- 多久没动：按第 2 节「没动多久」的日期分七段，点一段只看那一段。看快照时不画这一张和下一张：不知道快照是哪天拍的（审查 DC-12、DC-41）。
- 大小和多久没动：一个点一个项目，对数坐标。拖一个框只看框住的；键盘用不了拖框，下面有「只看半年没动、1 GB 以上的」按钮，左边的筛选也能做到同样的事。
- 占得最多的八个项目，按类别叠起来。

图上选的一段、一个框就是普通的筛选（`choose.js` 的 `idle`、`until`、`size`、`most`），列表上面写着筛了什么，各有一个去掉的按钮。

**项目详情**：能重新生成的文件夹（勾选框、凭什么认的、里面最大的几样、看得出来的 Python 版本、CMake 的生成器、.NET 的目标），项目总共多大、各部分多大，源码上次改动是哪个文件，版本库，依赖清单，锁定版本的文件，每一类的代价和重新生成的命令。后到的内容只加在下面，不把勾选框顶开，也不重画已经有的：用户折起、展开过的说明照样。

**重新生成的命令**（`web/core/redo.js`）只在文件名说得清用的是哪个工具时才写：`pnpm-lock.yaml` 或 `node_modules/.modules.yaml` 是 pnpm，`uv.lock` 是 uv，等等；看不出来就不写，不猜。**命令要被人贴进终端，所以别人起的名字只有全是字母、数字、点、横线、下划线，并且不以横线开头时，才写进命令**；不然整条不写。要在哪个文件夹里运行，写在命令外面。页面不能写剪贴板（plugins.md 第 5 节），点一下选中整条，用户自己按 Ctrl+C。

**查找的时候**：四步各做到几分之几（总数会变多，因为核对时会发现新的；没有总数的不画进度条），已经找到几个项目、几个文件夹、多少 GB，过了几秒。超过 4 秒写为什么慢：扫描很大，或者程序限制插件每秒大约问 30 次。没有结果的地方先画骨架。那一块里有「停止」，和正在看哪个文件夹。程序有 `sk.busy`（plugins.md 第 5.7 节）时，进度条、那一行字和「停下」由程序画，页面只留四步的数和已经找到的。报进度和问问题排的是同一条队，所以隔 0.25 秒才报一次最新的（审查 DC-47）。已经列出来的行不动，新的按大小插进去；鼠标在列表上移动时先不改，免得点错。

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
| `web/core/reader.js` | 问程序：会算全盘的同时最多几个，几个问题攒成一次问，记住取过的列表，一处失败不连累别的，能停 |
| `web/core/dates.js` | 给几百个文件夹各问一件事，又不让程序每次重算 |
| `web/core/look.js` | 怎么用 `find` 和 `list_children` 查一个很大的扫描：少搜几次，找到一个出一个 |
| `web/core/redo.js` | 把扫描到的名字放进要给人复制的命令里，什么时候可以 |
| `web/core/paths.js` | 路径里的 `~`；把名字原样写进查询 |
| `web/main.js` | 权限被用户关掉、扫描换了、用户从删除篮回来，各怎么办；边找边画，又不打断正在用的人 |
| `web/basket.js` | 往删除篮里放：程序先问用户，插件怎么等、怎么说结果 |
| `web/ui/charts.js` | 不带依赖的图表，用元素画，跟着主题变 |
| `web/ui/dom.js` | 不用 `innerHTML` 建界面 |
| `web/style.css` | 跟着程序的颜色和字体；同一份页面怎么既当面板又当整页 |
