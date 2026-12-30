// 测试用的假项目：一块「盘」上的各种文件夹，能重新生成的和不该认的都有。内容全是假的。

import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const BIG = 1_200_000;
/** 放测试数据的地方。不能在系统的临时文件夹里：SpaceKnife 的规则把那里整个认成临时文件，什么都不会列。 */
export const WORK = process.env.SK_TEST_WORK ?? join(import.meta.dirname, ".work");
export function workFolder() {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, "t-"));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) };
}

/** 写一个文件：多大、几天前改的。 */
export function writer(root) {
  return (path, size = 10, days = 0) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(size, 7));
    const at = Date.now() / 1000 - days * 86400;
    utimesSync(file, at, at);
  };
}

export function makeTree(root) {
  const f = writer(root);
  const big = (path, days = 0) => f(path, BIG, days);

  // ---------------------------------------------------------------- 该认的
  f("code/web-app/package.json", 10, 200);
  f("code/web-app/package-lock.json", 10, 200);
  f("code/web-app/src/main.js", 10, 200);
  big("code/web-app/node_modules/lib/index.js");
  big("code/web-app/node_modules/lib/build/x.js");
  big("code/web-app/.next/server.js");
  f("code/web-app/.next/package.json");
  big("code/web-app/dist/app.js", 200);

  f("code/old-app/package.json", 10, 210); // 源码和产物都很久没动
  f("code/old-app/yarn.lock", 10, 210);
  big("code/old-app/node_modules/x/x.js", 200);

  f("code/rust-tool/Cargo.toml", 10, 40);
  f("code/rust-tool/src/main.rs", 10, 40);
  f("code/rust-tool/.git/HEAD");
  f("code/rust-tool/.git/worktrees/feature/gitdir");
  f("code/rust-tool/target/CACHEDIR.TAG");
  big("code/rust-tool/target/debug/a.rlib");
  // 主仓库里的 git 工作树：自己是一个项目，它的改动不算主仓库的
  f("code/rust-tool/.trees/feature/.git");
  f("code/rust-tool/.trees/feature/Cargo.toml");
  f("code/rust-tool/.trees/feature/src/main.rs", 10, 1);
  f("code/rust-tool/.trees/feature/target/.rustc_info.json");
  big("code/rust-tool/.trees/feature/target/debug/b.rlib");
  // 子模块的 .git 也是文件，主仓库的工作树名单里没有它
  f("code/rust-tool/libs/sub/.git", 10, 40);
  f("code/rust-tool/libs/sub/Cargo.toml", 10, 40);
  f("code/rust-tool/libs/sub/target/CACHEDIR.TAG");
  f("code/rust-tool/libs/sub/target/x86_64-pc-windows-msvc/CACHEDIR.TAG");
  big("code/rust-tool/libs/sub/target/x86_64-pc-windows-msvc/debug/c.rlib"); // 给别的系统编的，多一层
  // 不叫 target 的 cargo 产物，不在任何项目里
  f("builds/cargo-out/.rustc_info.json", 10, 100);
  big("builds/cargo-out/debug/d.rlib", 100);

  f("code/py-app/pyproject.toml");
  f("code/py-app/.venv/pyvenv.cfg");
  big("code/py-app/.venv/Lib/site-packages/x.py");
  f("code/py-app/pkg/__init__.py");
  big("code/py-app/pkg/__pycache__/x.pyc");
  f("code/py-env/.git/HEAD");
  f("code/py-env/requirements-dev.txt");
  f("code/py-env/env/pyvenv.cfg"); // 不叫 .venv
  big("code/py-env/env/Lib/x.py");

  f("code/cmake-app/CMakeLists.txt");
  f("code/cmake-app/build/CMakeCache.txt");
  f("code/cmake-app/build/CMakeFiles/cmake.check_cache");
  big("code/cmake-app/build/a.obj");
  f("code/cmake-app/build/App.sln"); // CMake 自己生成的，不说明这里是项目
  f("code/cmake-app/build/_deps/fmt-src/.git/HEAD"); // CMake 自己取来的仓库
  f("code/cmake-vs/CMakeLists.txt");
  f("code/cmake-vs/out/build/x64-Debug/CMakeCache.txt");
  f("code/cmake-vs/out/build/x64-Debug/CMakeFiles/cmake.check_cache");
  big("code/cmake-vs/out/build/x64-Debug/a.obj");

  f("code/net/App.csproj");
  big("code/net/bin/Debug/net9.0/App.dll");
  f("code/net/obj/project.assets.json");
  big("code/net/obj/Debug/net9.0/App.dll");
  f("code/unity/Assets/a.cs");
  f("code/unity/ProjectSettings/ProjectVersion.txt");
  f("code/unity/Library/ArtifactDB");
  big("code/unity/Library/x.bin");
  f("code/ue/Game.uproject");
  big("code/ue/Intermediate/Build/Win64/x.obj");
  big("code/ue/Saved/Autosaves/map.umap");
  f("code/php/composer.json");
  f("code/php/vendor/autoload.php");
  big("code/php/vendor/lib/x.php");
  f("code/go-app/go.mod");
  f("code/go-app/vendor/modules.txt");
  big("code/go-app/vendor/x/x.go");
  f("code/gradle-app/settings.gradle");
  f("code/gradle-app/app/build.gradle");
  f("code/gradle-app/app/build/intermediates/x");
  big("code/gradle-app/app/build/outputs/app.apk");
  f("code/java/pom.xml");
  f("code/java/target/classes/A.class");
  big("code/java/target/app.jar");
  f("code/nolock/package.json");
  big("code/nolock/node_modules/x/x.js");

  // 一个仓库里几个项目：这一个 300 天没动，仓库昨天还在改
  f("mono/.git/HEAD");
  f("mono/package.json", 10, 1);
  f("mono/pnpm-lock.yaml", 10, 1);
  f("mono/packages/a/package.json", 10, 300);
  f("mono/packages/a/index.js", 10, 300);
  big("mono/packages/a/node_modules/x/x.js", 300);

  f("code/x & !y; (z) #1/package.json", 10, 90);
  f("code/x & !y; (z) #1/a.js", 10, 90);
  big("code/x & !y; (z) #1/node_modules/x/x.js");

  // 由云盘程序同步的文件夹里的（cloudIn）
  f("cloud/notes-app/package.json", 10, 60);
  f("cloud/notes-app/yarn.lock", 10, 60);
  big("cloud/notes-app/node_modules/x/x.js", 60);

  // ---------------------------------------------------------------- 拿不准的
  f("code/odd/package.json");
  big("code/odd/target/x.bin"); // 没有旁证的 target
  f("code/icons/package.json");
  big("code/icons/build/icon.icns");
  f("code/py-list/.git/HEAD");
  f("code/py-list/env/pyvenv.cfg"); // 旁边没有依赖清单
  big("code/py-list/env/Lib/x.py");
  f("code/vs/App.sln"); // .vs 里有手写的调试设置
  f("code/vs/.vs/launch.vs.json");
  big("code/vs/.vs/App/index.db");
  f("code/mixed/Cargo.toml"); // 真的 target，里面又放了自己的东西
  f("code/mixed/target/CACHEDIR.TAG");
  f("code/mixed/target/debug/.cargo-lock");
  f("code/mixed/target/照片/1.jpg");
  big("code/mixed/target/debug/a.rlib");
  f("tools/some-tool/pyvenv.cfg"); // 不在项目里的环境：可能是装好的工具
  big("tools/some-tool/Lib/x.py");
  f("code/editable/pyproject.toml");
  f("code/editable/.venv/pyvenv.cfg");
  big("code/editable/.venv/Lib/x.py");
  f("code/editable/.venv/src/mine/.git/HEAD"); // 环境里有别人的仓库

  // ---------------------------------------------------------------- 不该认的
  big("资料/build/家庭照片/1.jpg"); // 用户自己起名叫 build 的资料夹
  big("资料/target/靶场/1.jpg");
  f("资料/build/inner-app/package.json"); // ……里面却套着一个项目
  big("资料/build/inner-app/node_modules/x/x.js");
  f("code/in-place/CMakeLists.txt"); // 直接在源码里编译的：它自己就是项目
  f("code/in-place/CMakeCache.txt");
  big("code/in-place/main.o");
  f("code/venv-in-place/pyvenv.cfg"); // 把环境建在了项目文件夹里
  f("code/venv-in-place/requirements.txt");
  big("code/venv-in-place/Lib/x.py");
  f("code/scripts/package.json"); // build 里是另一个项目
  f("code/scripts/build/package.json");
  big("code/scripts/build/data.bin");
  f("code/stuff/package.json"); // 旁边没有 .NET 项目的 bin，没有旁证的 vendor
  big("code/stuff/bin/tool.exe");
  big("code/stuff/vendor/zlib/zlib.c");
  f("code/library/README.md");
  f("code/library/Library/ScriptAssemblies/a.dll"); // 旁边没有 Assets、ProjectSettings
  big("code/library/Library/books.db");
  f("code/small/package.json"); // 太小
  f("code/small/node_modules/x.js", 100_000);
  big("somewhere/__pycache__/x.pyc"); // 不在项目里
  // 装好的程序里的，规则认得它们不是开发中的项目
  f("Users/lenny/AppData/Local/SomeApp/app-1.2.3/resources/app/package.json");
  big("Users/lenny/AppData/Local/SomeApp/app-1.2.3/resources/app/node_modules/x/x.js");
  f("Users/lenny/.vscode/extensions/ext/package.json");
  big("Users/lenny/.vscode/extensions/ext/node_modules/x/x.js");
  // Mac 上的程序是一个 .app 文件夹，放在哪都行：里面带着的是它的一部分，删了那个程序就坏了（审查 DC-76）
  f("Downloads/Helper.app/Contents/Resources/server/package.json");
  big("Downloads/Helper.app/Contents/Resources/server/node_modules/x/x.js", 300);
  f("Downloads/Lab.app/Contents/Resources/venv/pyvenv.cfg");
  big("Downloads/Lab.app/Contents/Resources/venv/Lib/x.py", 300);

  // ---------------------------------------------------------------- 共用的缓存
  f("Users/lenny/.cargo/registry/src/x/Cargo.toml");
  big("Users/lenny/.cargo/registry/src/x/target/x.rlib");
  big("Users/lenny/AppData/Local/npm-cache/_cacache/x");
  big("Users/lenny/AppData/Local/Packages/Linux/LocalState/ext4.vhdx");
  big("Users/lenny/.cargo/registry-old/x");
}

/** 让程序以为 `folder` 由 Nextcloud 同步：写一份它的配置（docs/places.md 第 2 节），返回指过去的环境变量。
 *  macOS 上配置的位置改不了，返回空的。 */
export function cloudIn(dir, folder) {
  const at = join(dir, "config", "Nextcloud", "nextcloud.cfg");
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, `[Accounts]\n0\\Folders\\1\\localPath=${folder.replaceAll("\\", "/")}/\n`);
  return { win32: { APPDATA: join(dir, "config") }, linux: { XDG_CONFIG_HOME: join(dir, "config") } }[process.platform] ?? {};
}

/** 很多项目，每个里面很多文件夹：看大扫描里快不快。文件夹是空的，只有一个文件占地方。三个里有一个是
 *  CMake 的：名字普通的产物要多查几样，慢也慢在这里。 */
export function makeMany(root, projects, folders) {
  const f = writer(root);
  for (let i = 0; i < projects; i++) {
    const at = `group${i % 12}/app${i}`;
    const cmake = i % 3 === 1;
    const made = cmake ? "build" : "node_modules";
    f(`${at}/${cmake ? "CMakeLists.txt" : "package.json"}`, 10, i);
    f(`${at}/src/a.c`, 10, i);
    if (i % 3 === 0) f(`${at}/.git/HEAD`);
    if (cmake) f(`${at}/build/CMakeCache.txt`), f(`${at}/build/CMakeFiles/x`);
    f(`${at}/${made}/big/a.bin`, BIG);
    for (let k = 0; k < folders; k++) mkdirSync(join(root, at, made, `lib${k % 50}`, `part${k}`), { recursive: true });
  }
}
