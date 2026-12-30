// The folders this plugin knows: what tools make, and can usually make again. A name proves nothing (a
// folder of photos can be called `build`), nor does a project file next to it: something of the tool's
// must lie in it.
//
//   names    what the folder is called; `any`: or, whatever its name, one of the proofs with this in it
//   proofs   one of these is enough. `beside`: all of it lies next to the folder; `inside`: all of it
//            lies directly in it; `some`: at least one of it does. `*` in a name is any text, a name with
//            `/` at its end is a folder's. No proofs at all: the name is enough
//   common   other things have this name too: a folder that is a project itself is not one, and one with
//            a project in it is doubtful, but for `deps`: they are other people's projects by nature
//   only     all that belongs directly in it; anything else makes it doubtful
//   nested   a folder in it is the tool's too, and proof as good as `some`, when one of `some` lies in that
//            one; `in`: only one with one of these names
//   yours    what somebody writes into it by hand
//   alone    in no project at all: "sure": it is listed all the same, "unsure": apart; without it: not
//   fetched  folders in it where the tool itself puts whole repositories or projects; any other in it is
//            somebody's work
//   brought  a program may bring its own along, and doesn't run without it (PROGRAM)
//   need     what making it again takes (NEEDS)
//   what, redo, lost, size   what it is, how it is made again, what does not come back, and why
//            deleting it can free less than it seems
//
// What lies in them was checked in December 2026 with real ones (cargo, CMake, .NET, Python, uv) and in
// the tools' documentation, as far as it says (docs/plugin-dev-cleanup.md, section 1). The texts give
// facts and costs, never "safe to delete": the plugin can't read what is in a file.

/** Left behind by the system in any folder. */
export const JUNK = [".DS_Store", "desktop.ini", "Thumbs.db", ".directory"];

export const KINDS = [
  {
    id: "node", title: "node_modules（依赖包）", names: ["node_modules"], brought: true, deps: true, alone: "unsure", need: "download",
    proofs: [{ beside: ["package.json"] }, { inside: [".package-lock.json"] }, { inside: [".modules.yaml"] }, { inside: [".yarn-integrity"] }, { inside: [".yarn-state.yml"] }],
    what: "npm、pnpm 或 Yarn 按 package.json 装进来的依赖。",
    redo: "在项目里运行 npm install（或 pnpm install、yarn install）。本机缓存里没有的要联网重新下载，带原生代码的包还要重新编译。",
    lost: "直接改过的依赖里的文件，手工拷进去的包，和用 npm link 接进来的链接。正在用它跑的程序、网站会停。",
    size: "pnpm 装的文件和它的仓库是同一份（硬链接）：删掉以后，腾出来的可能比这里写的少。",
  },
  {
    id: "rust", title: "Rust 编译产物（target）", names: ["target"], any: ".rustc_info.json", common: true, alone: "sure", need: "compile",
    proofs: [{ inside: [".rustc_info.json"] }, { inside: ["CACHEDIR.TAG"] }],
    only: ["debug/", "release/", "doc/", "package/", "tmp/", ".rustc_info.json", ".rustdoc_fingerprint.json", ".cargo-lock", "CACHEDIR.TAG", ".gitignore", "cargo-timings/", "criterion/", "nextest/", "miri/", "flycheck*/", "rust-analyzer/", "llvm-cov*/"],
    nested: { some: [".cargo-lock", ".fingerprint/", "CACHEDIR.TAG", ".rustc_info.json"] }, // another profile, or built for another system
    what: "cargo 编译出来的程序、库，和增量编译的缓存。",
    redo: "下次 cargo build 从头编译。依赖的源码还在 cargo 的缓存里就不用联网。",
    lost: "编译好的程序也在里面：还要用、别处没有的，先拷出来。criterion 的跑分历史也没有了。",
  },
  {
    id: "jvm", title: "Maven、sbt 编译产物（target）", names: ["target"], common: true, need: "compile",
    proofs: [{ beside: ["pom.xml"], some: ["classes/", "test-classes/", "maven-status/", "maven-archiver/"] }, { beside: ["build.sbt"], some: ["scala-*/", "streams/"] }],
    what: "Maven 或 sbt 编译出来的 class 文件、jar 和测试报告。",
    redo: "运行 mvn package（或 sbt compile）重新编译；本地仓库里没有的依赖要联网下载。",
    lost: "打好的 jar、war 也在里面：要发布或正在用的，先拷出来。",
  },
  {
    id: "gradle", title: "Gradle 编译产物（build）", names: ["build"], common: true, fetched: ["js", "wasm"], need: "compile",
    proofs: ["build.gradle", "build.gradle.kts"].map((file) => ({ beside: [file], some: ["classes/", "intermediates/", "test-results/"] })),
    what: "Gradle 编译出来的东西：class 文件、jar、apk、测试报告。",
    redo: "运行 gradlew build 重新编译；Gradle 的缓存里没有的依赖要联网下载。",
    lost: "打好的 jar、apk、aab 也在里面，还有混淆用的 mapping.txt（在 outputs/mapping 里）：已经发布的版本要靠当时的那一份看懂崩溃记录，重新编译得到的不一定一样。要留底的先拷出来。",
  },
  {
    id: "gradle-cache", title: "Gradle 给项目记的缓存（.gradle）", names: [".gradle"], need: "nothing",
    proofs: ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].map((file) => ({ beside: [file] })),
    what: "Gradle 记着哪些任务做过、结果有没有变，下次好少做一些。",
    redo: "下次运行 Gradle 时重建，不用联网，那一次会慢。",
    lost: "我们不知道有什么会丢。",
  },
  {
    id: "cmake", title: "CMake 编译文件夹", names: ["build"], any: "CMakeCache.txt", common: true, alone: "sure", fetched: ["_deps"], need: "compile",
    proofs: [{ inside: ["CMakeCache.txt", "CMakeFiles/"] }],
    what: "CMake 生成的工程文件，和编译出来的程序、库。",
    redo: "重新运行 cmake 配置，再编译。FetchContent 取的依赖要联网重新下载。",
    lost: "配置时手工给的选项（记在 CMakeCache.txt 里），编译好的程序，_deps 里直接改过的依赖。程序在这里运行过的话，它写下的数据、结果、日志也在里面。",
  },
  {
    id: "venv", title: "Python 虚拟环境", names: [".venv", "venv"], brought: true, any: "pyvenv.cfg", common: true, alone: "unsure", need: "download",
    proofs: [{ inside: ["pyvenv.cfg"] }],
    only: ["pyvenv.cfg", "Lib/", "lib/", "lib64*", "Scripts/", "bin/", "Include/", "include/", "share/", "etc/", "man/", ".gitignore", ".lock", "CACHEDIR.TAG", "pip-selfcheck.json"],
    what: "一份 Python 环境：解释器，和给这个项目装的包。",
    redo: "重新建环境，再按依赖清单安装（uv sync，或 pip install -r requirements.txt）。要联网重新下载，本机缓存里还有的除外。",
    lost: "手工装进去、没有写进依赖清单的包（包括从本地文件夹装的），删了就查不到装过什么。正在用它跑的程序、服务会停。",
    size: "uv 装的文件可能和它的缓存是同一份（硬链接）：删掉以后，腾出来的可能比这里写的少。",
  },
  {
    id: "tox", title: "tox、nox 的测试环境", names: [".tox", ".nox"], need: "download",
    proofs: [{ beside: ["tox.ini"] }, { beside: ["noxfile.py"] }, { beside: ["pyproject.toml"] }, { beside: ["setup.cfg"] }],
    what: "tox 或 nox 为测试建的几套 Python 虚拟环境。",
    redo: "下次运行 tox 或 nox 时重新建，要联网下载依赖。",
    lost: "手工装进这些环境里的包。",
  },
  {
    id: "pycache", title: "Python 字节码（__pycache__）", names: ["__pycache__"], need: "nothing",
    what: "Python 运行时自动存下的 .pyc 文件。",
    redo: "Python 下次运行时重新生成，不用联网，第一次启动稍慢。",
    lost: "只有 .pyc、没有源码的模块（很少见）就不能用了。",
  },
  {
    id: "tools", title: "检查和测试工具的缓存", names: [".mypy_cache", ".pytest_cache", ".ruff_cache", ".parcel-cache", ".turbo"], need: "nothing",
    what: "mypy、pytest、Ruff、Parcel、Turborepo 在项目里存的缓存。",
    redo: "工具下次运行时自动重建，不用联网，第一次慢一些。",
    lost: "pytest 记着的「上次失败的测试」。",
  },
  {
    id: "web", title: "前端框架的构建产物", names: [".next", ".nuxt", ".svelte-kit", ".vite", ".angular", ".docusaurus"], brought: true, need: "compile",
    proofs: [{ beside: ["package.json"] }],
    what: "Next.js、Nuxt、SvelteKit、Vite、Angular、Docusaurus 生成的页面和构建缓存。",
    redo: "运行项目的 dev 或 build 命令重新生成，通常不用联网。",
    lost: "如果这台电脑就用它提供网站，删了网站会停，直到重新构建。",
  },
  {
    id: "nitro", title: "Nuxt、Nitro 打好的网站（.output）", names: [".output"], brought: true, common: true, fetched: ["server"], need: "compile",
    proofs: [{ beside: ["package.json"], some: ["nitro.json", "server/", "public/"] }],
    what: "Nuxt 或 Nitro 构建好、可以直接运行的网站。",
    redo: "运行 nuxt build（或 nuxt generate）重新生成，通常不用联网。",
    lost: "如果这台电脑就用它提供网站，删了网站会停，直到重新构建。",
  },
  {
    id: "dotnet", title: ".NET 编译产物（bin、obj）", names: ["bin", "obj"], common: true, need: "compile",
    proofs: ["*.csproj", "*.fsproj", "*.vbproj"].map((file) => ({ beside: [file], some: ["Debug/", "Release/", "project.assets.json"] })),
    nested: { in: ["x64", "x86", "ARM", "ARM64", "AnyCPU", "Any CPU", "Win32"], some: ["Debug/", "Release/"] },
    only: ["Debug/", "Release/", "project.assets.json", "project.packagespec.json", "project.nuget.cache", "*.nuget.dgspec.json", "*.nuget.g.props", "*.nuget.g.targets", "*.nuget.cache", "*.cache", "rider.project.*"],
    what: ".NET 项目编译出来的程序（bin）和中间文件（obj）。",
    redo: "运行 dotnet build 重新编译；NuGet 缓存里没有的包要联网下载。",
    lost: "程序运行时写在 bin 里的数据、日志，手工放进去的配置文件和引用的 DLL。正在从这里运行的程序会停。",
  },
  {
    id: "vs", title: "Visual Studio 的缓存（.vs）", names: [".vs"], yours: ["launch.vs.json", "tasks.vs.json"], need: "settings",
    proofs: [{ beside: ["*.sln"] }, { beside: ["*.slnx"] }, { beside: ["*.csproj"] }, { beside: ["*.vcxproj"] }, { beside: ["CMakeLists.txt"] }],
    what: "Visual Studio 给这个解决方案存的代码索引和界面状态。",
    redo: "下次打开解决方案时重建索引，不用联网。先关掉 Visual Studio。",
    lost: "窗口布局、断点、打开着的文件这些个人状态，和手写的 launch.vs.json、tasks.vs.json（怎么调试、怎么编译），不会重建。",
  },
  {
    id: "unity", title: "Unity 的导入缓存（Library）", names: ["Library"], common: true, need: "import",
    proofs: [{ beside: ["Assets", "ProjectSettings"], some: ["ArtifactDB", "ScriptAssemblies/"] }],
    what: "Unity 把 Assets 里的素材转换以后存的结果，和编译好的脚本。",
    redo: "下次用 Unity 打开项目时重新导入，大项目可能要几小时；注册表里的包要联网下载。",
    lost: "编辑器记着的当前场景和构建目标，和直接改过的 PackageCache 里的包。",
  },
  {
    id: "unreal", title: "Unreal 的中间文件（Intermediate）", names: ["Intermediate"], common: true, need: "compile",
    proofs: [{ beside: ["*.uproject"], some: ["Build/", "ProjectFiles/", "CachedAssetRegistry*", "ShaderAutogen/"] }],
    what: "Unreal 编译的中间文件，和给 Visual Studio 生成的工程文件。",
    redo: "下次编译、生成工程文件时重建。",
    lost: "ProjectFiles 里 .vcxproj.user 记着的调试设置（命令行参数这些）。编译好的 Binaries 和存着自动保存的 Saved 不在这里列。",
  },
  {
    id: "unreal-ddc", title: "Unreal 转换好的素材（DerivedDataCache）", names: ["DerivedDataCache"], need: "import",
    proofs: [{ beside: ["*.uproject"] }],
    what: "Unreal 转换好的贴图、模型，和编译好的着色器。",
    redo: "打开项目时重新转换、重新编译着色器，大项目可能很久。",
    lost: "我们不知道有什么会丢。",
  },
  {
    id: "vendor", title: "vendor（Composer、Go 的依赖）", names: ["vendor"], brought: true, common: true, deps: true, need: "download",
    proofs: [{ beside: ["composer.json"], inside: ["autoload.php"] }, { beside: ["go.mod"], inside: ["modules.txt"] }],
    what: "Composer 或 go mod vendor 放进项目里的依赖。",
    redo: "运行 composer install（或 go mod vendor）。缓存里没有的要联网下载。",
    lost: "直接改过的依赖里的文件。正在用它跑的网站、服务会停。很多 Go 项目把 vendor 提交进仓库：删了，git 里会显示成一大批删除。",
  },
  {
    id: "pods", title: "CocoaPods 的依赖（Pods）", names: ["Pods"], common: true, deps: true, need: "download",
    proofs: [{ beside: ["Podfile"], inside: ["Manifest.lock"] }],
    what: "CocoaPods 按 Podfile 装进来的依赖。",
    redo: "运行 pod install，要联网下载。",
    lost: "直接改过的依赖里的文件。有的项目把 Pods 提交进仓库。",
  },
  {
    id: "swift", title: "Swift 编译产物（.build）", names: [".build"], fetched: ["checkouts", "repositories"], need: "compile",
    proofs: [{ beside: ["Package.swift"] }],
    what: "Swift Package Manager 编译出来的东西，和它取来的依赖。",
    redo: "运行 swift build 重新编译，依赖要联网重新下载。",
    lost: "编译好的程序，和 .build/checkouts 里直接改过的依赖。",
  },
  {
    id: "dart", title: "Flutter 编译产物（build）", names: ["build"], common: true, need: "compile",
    proofs: [{ beside: ["pubspec.yaml"], some: ["flutter_assets/", ".last_build_id", "*.dill.track.dill"] }],
    what: "Flutter 编译出来的程序、安装包和中间文件。",
    redo: "运行 flutter build 重新编译；缓存里没有的包要联网下载。",
    lost: "打好的 apk、ipa、安装包也在里面，还有 --split-debug-info 存的符号文件：已经发布的版本要靠当时的那一份看懂崩溃记录。要留底的先拷出来。",
  },
  {
    id: "dart-tool", title: "Dart 工具的缓存（.dart_tool）", names: [".dart_tool"], need: "download",
    proofs: [{ beside: ["pubspec.yaml"] }],
    what: "Dart、Flutter 的工具存的缓存，和记着用了哪些包的清单。",
    redo: "运行 dart pub get（或 flutter pub get）；本机缓存里没有的包要联网下载。",
    lost: "我们不知道有什么会丢。",
  },
  {
    id: "zig", title: "Zig 的缓存", names: [".zig-cache", "zig-cache"], need: "compile",
    proofs: [{ beside: ["build.zig"] }],
    what: "zig build 存的编译缓存。",
    redo: "下次 zig build 从头编译，不用联网。",
    lost: "我们不知道有什么会丢。编译好的程序在 zig-out，这里不列。",
  },
];

/** Names that are often made by a tool and often are not: when nothing proves it, but the folder is in
 *  a project, it is shown apart, with why. */
export const UNSURE = {
  node_modules: "旁边没有 package.json，里面也没有包管理器留下的记录：不知道照什么重新装。",
  target: "没有看到 cargo、Maven 或 sbt 留下的东西：看不出是哪个工具生成的，也可能是你自己放的。",
  build: "有的项目把构建脚本、图标这些源文件放在 build 里，也有的是工具生成的。没有找到能说明它是哪一种的东西。",
  dist: "常是打包好的成品，可能正要发布，也可能提交进了仓库。只凭名字和位置分不出来。",
  out: "常是导出或编译的结果，也可能是要留着的成品。只凭名字和位置分不出来。",
  ".venv": "名字像虚拟环境，里面却没有 pyvenv.cfg：可能是很旧的 virtualenv 建的，也可能不是环境。",
  venv: "名字像虚拟环境，里面却没有 pyvenv.cfg：可能是很旧的 virtualenv 建的，也可能不是环境。",
};

/** Why a folder that was recognised is shown apart all the same. */
export const DOUBTS = {
  extra: "里面还有不像是工具放的：{names}。先看看是不是你自己的。",
  lacks: "旁边有 {names}，里面却没有看到这个工具留下的东西：可能是你自己放的。",
  yours: "里面有手写的 {names}，不会重新生成。",
  partial: "里面直接放着的东西太多，没有看全。",
  unseen: "没有看成里面都有什么（读不到，或者刚被改动），不知道有没有别的东西。",
  unchecked: "东西太多，没有查完里面有没有别人的项目或版本库。只看它所在的文件夹再查一次。",
  repository: "里面还有版本库（{name}）：没有提交、没有推送的改动会跟着没有。",
  project: "里面还有一个项目（{name}），看不出是不是工具放的。",
  program: "它在一个像是程序的文件夹里（{name}，里面直接放着程序的文件）：可能是那个程序自带的，删了那个程序就不能用了。",
  synced: "里面有 {names} 的整个同步文件夹：删了它，云端和你的其他设备上的也可能会删。",
  list: "旁边没有依赖清单（requirements.txt、pyproject.toml 等）：删了就查不到装过什么。",
};
export const ALONE = {
  node: "它不在任何项目里：可能是装在用户文件夹里的，也可能属于某个装好的程序。",
  venv: "它不在任何项目里：可能是某个装好的工具的环境，pipx、uv tool 就是这样装的。",
};

/** Names nothing but a tool's folder has. */
export const SPECIAL = KINDS.filter((k) => !k.common).flatMap((k) => k.names);

/** Kinds of the same tools, in the order the charts have them; each has a colour (style.css, `--of-…`). */
export const FAMILIES = {
  js: ["node", "web", "nitro"], rust: ["rust"], python: ["venv", "tox", "pycache"], native: ["cmake", "zig"],
  jvm: ["jvm", "gradle", "gradle-cache"], dotnet: ["dotnet", "vs"], game: ["unity", "unreal", "unreal-ddc"],
  other: ["vendor", "pods", "swift", "dart", "dart-tool", "tools"],
};

export const NEEDS = { download: "要重新下载", compile: "要重新编译", import: "要重新导入", nothing: "工具会自己重建", settings: "里面有个人设置" };

/** What version control keeps in a folder. `.git` is a file in a worktree or a submodule. */
export const REPOSITORY = [".git", ".hg", ".svn", ".jj"];
/** What makes a folder a project. */
export const PROJECT = [...REPOSITORY, "Cargo.toml", "package.json", "pyproject.toml", "setup.py", "requirements.txt", "go.mod", "pom.xml", "build.sbt", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "CMakeLists.txt", "composer.json", "Podfile", "Package.swift", "pubspec.yaml", "build.zig", "ProjectSettings", "*.sln", "*.slnx", "*.csproj", "*.fsproj", "*.vbproj", "*.uproject"];
/** Of these, what a build never writes into its own output (CMake makes *.sln and *.csproj there). */
export const SOURCE = PROJECT.filter((name) => !name.startsWith("*") && name !== "ProjectSettings");

/** What lies right in the folder of a program that somebody put wherever they liked; all of a line. Many bring
 *  their own node_modules or Python along, with a package.json next to it, and don't run without. */
export const PROGRAM = [["*.exe", "*.dll"], ["*.exe", "package.json"], ["unins*.exe"], ["icudtl.dat"], ["AppRun"]];

/** What a dependency can be installed from exactly as it was, and what a Python environment can. */
export const LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
export const PYTHON_LISTS = ["uv.lock", "poetry.lock", "pdm.lock", "Pipfile", "pyproject.toml", "setup.py", "environment.yml", "requirements*.txt"];
