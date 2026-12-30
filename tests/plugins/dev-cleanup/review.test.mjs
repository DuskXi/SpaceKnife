// 「开发者清理」插件的独立审查：每一条发现一个测试，名字以编号开头（docs/plugin-dev-cleanup-review.md）。
//   node --test tests/plugins/dev-cleanup/review.test.mjs
// 没改好的现在会失败。写的是该有的结果，不管用什么办法做到。要先编出 spaceknife-cli（见 tools.mjs）。
// 和 core.test.mjs 一样不能把 SK_TEST_WORK 放在系统的临时文件夹里。界面上的在 review-ui.test.mjs。

import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { asHome } from "./review-page.mjs";
import { startTools } from "./tools.mjs";
import { cloudIn, workFolder, writer } from "./tree.mjs";

const PLUGIN = join(import.meta.dirname, "../../../plugins/spaceknife.dev-cleanup");
const WEB = "../../../plugins/spaceknife.dev-cleanup/web";
const { look } = await import(`${WEB}/core/look.js`);
const { CACHES } = await import(`${WEB}/core/caches.js`);
const { KINDS } = await import(`${WEB}/core/kinds.js`);
const { choose, isIdle, NO_FILTER, DAY } = await import(`${WEB}/core/choose.js`);
const { listAsCsv } = await import(`${WEB}/core/csv.js`);
const { visible } = await import(`${WEB}/ui/dom.js`);
const { fits, isInstalled, nameOf, parentOf } = await import(`${WEB}/core/paths.js`);

const BIG = 1_200_000;
const HALF_A_YEAR = 180;

function makeTree(disk) {
  const f = writer(disk);
  const big = (path, days = 0) => f(path, BIG, days);
  const git = (at, days = 300) => f(`${at}/.git/HEAD`, 10, days);

  // DC-61　项目今天在改，只看它的一个子文件夹：那里有个很久没动的编译文件夹
  f("wide/CMakeLists.txt", 10, 300);
  f("wide/src/main.cpp", 10, 0);
  f("wide/native/build/CMakeCache.txt", 10, 300);
  f("wide/native/build/CMakeFiles/x", 10, 300);
  big("wide/native/build/a.obj", 300);

  // DC-62　产物里直接有 *.sln、*.csproj 这类
  for (const [at, mark, dir, proof, other] of [["selfg", "build.gradle", "build", "classes/a.class", "App.sln"], ["selfv", "composer.json", "vendor", "autoload.php", "Demo.csproj"]]) {
    f(`${at}/${mark}`, 10, 1);
    f(`${at}/src/a.txt`, 10, 1);
    f(`${at}/${dir}/${proof}`, 10, 300);
    f(`${at}/${dir}/${other}`, 10, 300);
    big(`${at}/${dir}/lib/x.bin`, 300);
  }

  // DC-63　编译文件夹起名叫 vendor，里面有自己的项目
  f("named/CMakeLists.txt", 10, 300);
  f("named/vendor/CMakeCache.txt", 10, 300);
  f("named/vendor/CMakeFiles/x", 10, 300);
  big("named/vendor/a.obj", 300);
  f("named/vendor/mine/package.json", 10, 300);

  // DC-15　工作树在主仓库里面
  git("trees/main");
  f("trees/main/.git/worktrees/feature/gitdir", 10, 300);
  f("trees/main/feature/.git", 10, 300);
  f("trees/main/feature/package.json", 10, 300);
  big("trees/main/feature/node_modules/x/x.js", 300);

  // DC-25　看全了、没有别人东西的一个 build、一个 .vs
  f("sln2/App.sln", 10, 300);
  big("sln2/.vs/x.suo", 300);
  f("mobile2/build.gradle", 10, 300);
  f("mobile2/build/classes/a.class", 10, 300);
  big("mobile2/build/libs/a.jar", 300);

  // DC-64　子模块：它的 .git 是一个文件，更新子模块时重写
  git("outer");
  f("outer/package.json", 10, 300);
  big("outer/node_modules/x/x.js", 300);
  f("outer/sub/.git", 10, 5);
  f("outer/sub/a.txt", 10, 300);

  // DC-01　python -m venv . 建在自己的文件夹里：代码和数据就在旁边，没有 requirements.txt 这类标志
  git("lab");
  f("lab/analysis/pyvenv.cfg", 10, 300);
  f("lab/analysis/Scripts/python.exe", 10, 300);
  big("lab/analysis/Lib/site-packages/numpy/x.pyd", 300);
  f("lab/analysis/main.py", 5000, 300);
  big("lab/analysis/measurements/2025.csv", 300);

  // DC-02　旁边有工程文件，里面却没有一样是工具生成的
  f("web/Site.csproj", 10, 300);
  big("web/bin/VendorSdk.dll", 300); // 手放进去引用的，没有 Debug、Release
  f("game/build.gradle", 10, 300); // 输出改到了别处，build 是手写的
  f("game/build/README.md", 10, 300);
  big("game/build/art/logo.psd", 300);
  f("tool/Cargo.toml", 10, 300); // CARGO_TARGET_DIR 指到别处，target 是自己的
  big("tool/target/photos/1.jpg", 300);
  // 对照：真的产物照样要认出来
  f("real/Cargo.toml", 10, 300);
  f("real/target/CACHEDIR.TAG", 10, 300);
  big("real/target/debug/a.rlib", 300);
  f("realnet/App.csproj", 10, 300);
  big("realnet/bin/Debug/net9.0/App.dll", 300);

  // DC-03　没有依赖清单：删了就不知道装过什么。pyenv 的环境就是这样
  f("home/.pyenv/README.md", 10, 300);
  git("home/.pyenv");
  f("home/.pyenv/versions/myenv/pyvenv.cfg", 10, 300);
  big("home/.pyenv/versions/myenv/lib/python3.12/site-packages/x.py", 300);

  // DC-04　旁边就有 requirements.txt
  f("listed/requirements.txt", 10, 300);
  f("listed/main.py", 10, 300);
  f("listed/.venv/pyvenv.cfg", 10, 300);
  big("listed/.venv/Lib/x.py", 300);

  // DC-05　源码 300 天没改，产物今天刚生成：刚解压、刚装好、天天在运行，都是这样
  f("fresh/package.json", 10, 300);
  f("fresh/package-lock.json", 10, 300);
  f("fresh/index.js", 10, 300);
  big("fresh/node_modules/x/x.js", 0);
  big("fresh/.next/server.js", 0);

  // DC-08　别的版本管理的工作副本放在产物里
  f("sim/CMakeLists.txt", 10, 300);
  f("sim/build/CMakeCache.txt", 10, 300);
  big("sim/build/a.obj", 300);
  f("sim/build/cases/.hg/hgrc", 10, 300);
  big("sim/build/cases/run1.dat", 300);
  f("sim2/CMakeLists.txt", 10, 300);
  f("sim2/build/CMakeCache.txt", 10, 300);
  big("sim2/build/a.obj", 300);
  f("sim2/build/cases/.svn/wc.db", 10, 300);

  // ……或者一个还没有用 git 的项目
  f("svc/Cargo.toml", 10, 300);
  f("svc/target/CACHEDIR.TAG", 10, 300);
  big("svc/target/debug/a.rlib", 300);
  f("svc/target/notes-app/package.json", 10, 300);
  big("svc/target/notes-app/src/a.js", 300);

  // DC-22　装好的编辑器扩展、程序插件自带的依赖（内置规则只写了 VS Code 和 Cursor）
  for (const at of [".vscode-oss/extensions/ext", ".windsurf/extensions/ext", "AppData/Roaming/Elgato/StreamDeck/Plugins/a.sdPlugin", ".local/share/nvim/lazy/preview/app"]) {
    f(`Users/lenny/${at}/package.json`, 10, 300);
    big(`Users/lenny/${at}/node_modules/x/x.js`, 300);
  }

  // DC-23　一个文件夹里直接有 4000 个以上的项，项目标志排在后面
  f("huge/build.gradle", 10, 300);
  for (let i = 0; i < 4100; i++) f(`huge/build/a${i}.txt`, 1, 300);
  f("huge/build/package.json", 10, 300);
  big("huge/build/z.bin", 300);

  // DC-09　名字重复的路径：项目叫 app，src/app/target 是今天写的源码
  f("app/Cargo.toml", 10, 300);
  f("app/target/CACHEDIR.TAG", 10, 300);
  big("app/target/debug/a.rlib", 300);
  f("app/src/app/target/new.rs", 10, 0);

  // DC-06　一个仓库里 300 天没动的包，仓库今天还在改
  git("mono", 0);
  f("mono/package.json", 10, 0);
  f("mono/packages/a/package.json", 10, 300);
  big("mono/packages/a/node_modules/x/x.js", 300);

  // DC-24　.NET：平台名、Release 开头的不一定是产物
  f("native/Site.csproj", 10, 300);
  big("native/bin/x64/VendorSdk.dll", 300); // 第三方的原生 DLL 常按平台手放成这样
  big("native/bin/x86/VendorSdk.dll", 300);
  f("shipped/App.csproj", 10, 300);
  big("shipped/bin/Release-v1.2.zip", 300); // 存着的发布包：是文件，不是文件夹
  f("shipped2/App.csproj", 10, 300);
  big("shipped2/bin/Releases/v1.0/setup.exe", 300);
  f("platform/App.csproj", 10, 300); // 对照：指定了平台时，产物真的在这一层下面
  big("platform/bin/x64/Debug/net9.0/App.dll", 300);

  // DC-26　target 里自己存的发布包，下面正好有个 release
  f("kept/Cargo.toml", 10, 300);
  f("kept/target/CACHEDIR.TAG", 10, 300);
  big("kept/target/debug/a.rlib", 300);
  big("kept/target/已发布/release/v1.0-setup.exe", 300);
  // 对照：真的 cargo 给别的系统编的、另一个 profile
  f("cross/Cargo.toml", 10, 300);
  f("cross/target/CACHEDIR.TAG", 10, 300);
  f("cross/target/aarch64-apple-darwin/CACHEDIR.TAG", 10, 300);
  big("cross/target/aarch64-apple-darwin/debug/a.rlib", 300);
  f("cross/target/dist/.cargo-lock", 10, 300);
  big("cross/target/dist/deps/a.rlib", 300);

  // DC-27　.output 不是只有 Nuxt 才用
  f("study/package.json", 10, 300);
  big("study/.output/实验结果/1.csv", 300);
  f("nuxt/package.json", 10, 300);
  f("nuxt/.output/nitro.json", 10, 300);
  big("nuxt/.output/server/index.mjs", 300);

  // DC-30　项目放在名叫 js、server、wasm 的文件夹里：很常见
  f("js/mobile/build.gradle", 10, 300);
  big("js/mobile/build/classes/a.class", 300);
  f("js/mobile/build/notes-app/package.json", 10, 300);
  big("js/mobile/build/notes-app/src/a.js", 300);
  f("server/site/package.json", 10, 300);
  f("server/site/.output/nitro.json", 10, 300);
  big("server/site/.output/public/index.html", 300);
  f("server/site/.output/notes-app/package.json", 10, 300);
  // 对照：同样的东西放在别的名字下面，和 Kotlin/JS 自己的 build/js
  f("mobile/build.gradle", 10, 300);
  big("mobile/build/classes/a.class", 300);
  f("mobile/build/notes-app/package.json", 10, 300);
  f("ci/.build/mobile/build.gradle", 10, 300); // 上级叫只有工具才用的名字
  big("ci/.build/mobile/build/classes/a.class", 300);
  f("ci/.build/mobile/build/notes-app/package.json", 10, 300);
  f("deps/CMakeLists.txt", 10, 300);
  f("deps/build/CMakeCache.txt", 10, 300);
  f("deps/build/CMakeFiles/x", 10, 300);
  big("deps/build/a.obj", 300);
  f("deps/build/work/_deps/.git/HEAD", 10, 300); // 不是 CMake 自己的 build/_deps
  f("old/build.gradle", 10, 300);
  big("old/build/classes/a.class", 300);
  f("old/build/old-site/js/.git/HEAD", 10, 300); // 自己的仓库，不是 Kotlin/JS 的 build/js
  f("kjs/build.gradle", 10, 300);
  big("kjs/build/classes/a.class", 300);
  f("kjs/build/js/package.json", 10, 300);

  // DC-25　查不成的
  f("sln/App.sln", 10, 300);
  big("sln/.vs/App/v17/Browse.VC.db", 300);
  f("sln/.vs/launch.vs.json", 500, 300);
  f("svc2/CMakeLists.txt", 10, 300);
  f("svc2/build/CMakeCache.txt", 10, 300);
  f("svc2/build/CMakeFiles/x", 10, 300);
  big("svc2/build/a.obj", 300);
  f("svc2/build/notes-app/package.json", 10, 300);

  // DC-31　云盘的整个同步文件夹建在了产物里
  f("holder/CMakeLists.txt", 10, 300);
  f("holder/build/CMakeCache.txt", 10, 300);
  f("holder/build/CMakeFiles/x", 10, 300);
  big("holder/build/a.obj", 300);
  big("holder/build/我的同步/论文.docx", 300);

  // DC-40　没认出来的文件夹里套着依赖包，包里又有 .NET 的工程
  f("shell/package.json", 10, 300);
  f("shell/out/app/package.json", 10, 300);
  f("shell/out/app/node_modules/win-addon/Addon.csproj", 10, 300);
  big("shell/out/app/node_modules/win-addon/bin/Debug/Addon.dll", 300);

  // DC-07　读不到的文件夹
  f("closed/Cargo.toml", 10, 300);
  f("closed/target/CACHEDIR.TAG", 10, 300);
  big("closed/target/debug/a.rlib", 300);
  f("closed/src/.keep", 10, 300);
}

let work, disk, tools, scan, result;
const rel = (path) => path.slice(disk.length + 1).replaceAll("\\", "/");
const sure = (path, r = result) => r.projects.flatMap((p) => p.items).find((i) => rel(i.path) === path);
const unsure = (path, r = result) => r.unsure.find((i) => rel(i.path) === path);
const project = (name, r = result) => r.projects.find((p) => rel(p.path) === name);

before(async () => {
  work = workFolder();
  disk = join(work.dir, "disk");
  makeTree(disk);
  const env = cloudIn(work.dir, join(disk, "synced"));
  appendFileSync(join(work.dir, "config", "Nextcloud", "nextcloud.cfg"), `0\\Folders\\2\\localPath=${join(disk, "holder", "build", "我的同步").replaceAll("\\", "/")}/\n`);
  tools = await startTools(join(work.dir, "home"), env);
  const { scan_id } = await tools.call("scan", { paths: [disk] });
  scan = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  result = await look({ tools, scan });
});
after(async () => {
  await tools?.stop();
  work?.remove();
});

// -------------------------------------------------------------------- 认错

test("DC-01 虚拟环境里混着自己的代码和数据，不能算能重新生成的", () => {
  assert.equal(sure("lab/analysis"), undefined, "main.py 和 measurements 在里面，却列成了能重新生成的");
});

test("DC-02 只有旁边的工程文件作证、里面看不出是产物的，不能算认出来了", () => {
  assert.ok(sure("real/target"), "对照：真的 target 要认出来");
  assert.ok(sure("realnet/bin"), "对照：真的 bin 要认出来");
  for (const path of ["web/bin", "game/build", "tool/target"]) assert.equal(sure(path), undefined, `${path} 里没有一样是工具生成的`);
});

test("DC-03 没有依赖清单的虚拟环境，不能一边说能重新生成一边说查不到装过什么", () => {
  assert.equal(sure("home/.pyenv/versions/myenv"), undefined);
});

test("DC-04 旁边有 requirements.txt，就不能说没有依赖清单", () => {
  assert.ok(fits({ name: "requirements.txt" }, "requirements*.txt", "C:\\x"), "* 也要能是空的");
  assert.ok(!fits({ name: ".sln" }, "*.sln", "C:\\x"), "*.sln 仍然要有名字");
  assert.deepEqual((sure("listed/.venv") ?? unsure("listed/.venv")).notes, []);
});

test("DC-08 里面有 Mercurial、Subversion 的工作副本，和 git 仓库一样提醒", () => {
  assert.equal(sure("sim/build"), undefined, "里面有 .hg");
  assert.equal(sure("sim2/build"), undefined, "里面有 .svn");
});

test("DC-08 里面直接放着一个没有用 git 的项目，也要提醒", () => {
  assert.equal(sure("svc/target"), undefined, "notes-app 有自己的 package.json 和 src");
});

test("DC-22 装好的扩展、插件自带的依赖，不是用户在开发的项目", () => {
  const all = result.projects.flatMap((p) => p.items.map((i) => rel(i.path))).filter((p) => p.startsWith("Users/"));
  assert.deepEqual(all, []);
});

test("DC-23 只看了前 4000 项的文件夹，不能当成看全了", () => {
  assert.ok(!sure("huge/build") || result.cut, "build 里的 package.json 没有看到，页面也不会说没看全");
});

test("DC-10 区分大小写的系统上，Bin 不是 bin，Obj 不是 obj", async () => {
  for (const name of ["Bin", "Obj"]) assert.ok(!fits({ name, dir: true }, name.toLowerCase(), `/home/lenny/net/${name}`), name);
  if (process.platform === "win32") return; // （认是程序认的，见 docs/plugins.md 第 5.9 节：路径以 / 开头的一字不差）
  const net = join(work.dir, "case");
  const f = writer(net);
  f("App.csproj");
  for (const name of ["Bin", "Obj"]) f(`${name}/Debug/车.obj`, BIG);
  const { scan_id } = await tools.call("scan", { paths: [net] });
  const r = await look({ tools, scan: (await tools.call("list_scans")).scans.find((x) => x.scan_id === scan_id) });
  assert.deepEqual([...r.projects, ...r.unsure], []);
});

test("DC-24 .NET 的 bin：平台名、Release 开头的文件和文件夹，单凭它们不算认出来", () => {
  assert.ok(sure("platform/bin"), "对照：x64 下面有 Debug 的是产物");
  for (const path of ["native/bin", "shipped/bin", "shipped2/bin"]) assert.equal(sure(path), undefined, path);
});

test("DC-25 没有看全的不能当成没有", async () => {
  /** 改一改程序对某个文件夹的那一行答复。 */
  const changed = (at, change) => look({ tools: { call: async (...a) => {
    const r = await tools.call(...a);
    for (const row of r.tables?.made?.rows ?? []) if (rel(row.path) === at) change(row);
    return r;
  } }, scan });
  assert.ok(sure("sln2/.vs") && sure("real/target") && sure("mobile2/build"), "对照：看全了的都认");
  assert.equal(sure("sln2/.vs", await changed("sln2/.vs", (r) => (r.inside_except_more = 3))), undefined, "还有 3 个文件没有给，可能有手写的设置");
  assert.equal(sure("real/target", await changed("real/target", (r) => (r.inside_more = 1))), undefined, "还有一个文件夹没有给，可能是自己的");
  assert.equal(sure("mobile2/build", await changed("mobile2/build", (r) => (r.measures.all.unread_folders = 1))), undefined, "里面有读不到的，不知道有没有别人的东西");
});

test("DC-26 target 里不认识的文件夹，要有 cargo 自己的标记才算 cargo 的", () => {
  assert.ok(sure("cross/target"), "对照：给别的系统编的、另一个 profile，都有标记");
  assert.equal(sure("kept/target"), undefined, "已发布/release 里是存着的安装包");
});

test("DC-27 .output 里要有 Nuxt（Nitro）的东西才算", () => {
  assert.ok(sure("nuxt/.output"));
  assert.equal(sure("study/.output"), undefined, "里面是实验结果");
});

test("DC-30 找里面有没有别的项目，不受项目放在哪个文件夹里影响", () => {
  assert.equal(sure("mobile/build"), undefined, "对照：notes-app 要提醒");
  assert.ok(sure("kjs/build"), "对照：build/js 是 Kotlin/JS 自己放的");
  assert.equal(sure("old/build"), undefined, "工具自己的 js 只在最上层，old-site/js 是别人的仓库");
  assert.equal(sure("deps/build"), undefined, "CMake 自己的 _deps 也只在最上层");
  assert.equal(sure("ci/.build/mobile/build"), undefined, "上级叫 .build，notes-app 就看不到了");
  assert.equal(sure("js/mobile/build"), undefined, "上级叫 js，notes-app 就看不到了");
  assert.equal(sure("server/site/.output"), undefined, "上级叫 server，notes-app 就看不到了");
});

test("DC-31 产物里包着云盘的整个同步文件夹，要提醒", { skip: process.platform === "darwin" && "macOS 上造不出来" }, async () => {
  const at = await tools.call("describe", { scan_id: scan.scan_id, path: join(disk, "holder", "build"), top: 0 });
  assert.deepEqual(at.location?.holds_synced_folder_of, ["Nextcloud"], "对照：程序认得出来");
  assert.equal(sure("holder/build"), undefined, "删了它，云端和别的设备上的也可能跟着没有");
});

test("DC-39 拿不准的文件夹很多时，里面的项目照样找得到", async () => {
  // 一条查询最长 8192 个字符（crates/sk-protocol 的过滤式）；文件夹都不深，路径也不算长
  const lots = join(work.dir, "lots");
  const f = writer(lots);
  for (let i = 0; i < 100; i++) {
    const at = `group-${i % 7}/客户项目 (${i})/packages/web-application`;
    f(`${at}/package.json`);
    f(`${at}/dist/demo/package.json`);
    f(`${at}/dist/demo/node_modules/x/x.js`, BIG);
  }
  const { scan_id } = await tools.call("scan", { paths: [lots] });
  const r = await look({ tools, scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id) });
  const found = r.projects.flatMap((p) => p.items).length;
  assert.equal(found, 100, `只找到 ${found} 个`);
});

test("DC-40 认出来的文件夹里面的，不再另外列一次", async () => {
  const r = await look({ tools, scan, under: join(disk, "shell") });
  assert.ok(sure("shell/out/app/node_modules", r), "对照：外面的要在");
  const all = [...r.projects.flatMap((p) => p.items), ...r.unsure].map((i) => rel(i.path));
  assert.deepEqual(all.filter((p) => p.startsWith("shell/out/app/node_modules/")), []);
});

// -------------------------------------------------------------------- 多久没动

test("DC-05 产物今天刚写过的项目，不能算半年没动", () => {
  assert.equal(isIdle(project("fresh"), HALF_A_YEAR), false);
});

test("DC-06 停在中间：没有取全的不能当成查完了，更不能先算很久没动", async () => {
  const stop = new AbortController();
  let asked = 0;
  const halted = { call: async (name, args, o) => {
    const r = await tools.call(name, args, o);
    if (++asked === 1) stop.abort(new Error("停")); // 第一页答了以后，用户按了停止
    return { ...r, next: "还有" };
  } };
  await assert.rejects(look({ tools: { call: async (name, args, o) => (o.signal.throwIfAborted(), halted.call(name, args, o)) }, scan, under: join(disk, "mono"), signal: stop.signal }), /停/);
});

test("DC-61 只看一个子文件夹时，项目和仓库在它外面：日期还是整个项目、整个仓库的", async () => {
  // （「在这里找」「看当前文件夹」就是这样看的）
  for (const [under, name] of [["mono/packages/a", "mono/packages/a"], ["wide/native", "wide"], ["wide/native/build", "wide"]]) {
    const r = await look({ tools, scan, under: join(disk, under) });
    const [p, whole] = [project(name, r), project(name)];
    assert.equal(isIdle(whole, HALF_A_YEAR), false, `对照：看整个扫描时，${name} 不算`);
    assert.equal(isIdle(p, HALF_A_YEAR), false, `只看 ${under}：今天还在改，却算半年没动`);
    assert.deepEqual([p.changed, p.file, p.around, p.last], [whole.changed, whole.file, whole.around, whole.last], under);
  }
});

test("DC-62 产物里有 *.sln、*.csproj：不能把产物自己当成项目，拿它自己的日期算没动多久", () => {
  for (const [name, dir] of [["selfg", "build"], ["selfv", "vendor"]]) {
    assert.ok(project(name), `${name}/${dir} 归到了 ${result.projects.filter((p) => rel(p.path).startsWith(name)).map((p) => rel(p.path))}`);
    assert.equal(isIdle(project(name), HALF_A_YEAR), false, "源码昨天才改过");
  }
});

test("DC-63 编译文件夹叫 vendor，里面有自己的项目：要提醒，不能当成依赖里别人的", () => {
  assert.equal(sure("named/vendor"), undefined, "里面的 mine 是用户自己的项目");
  assert.ok(unsure("named/vendor"));
});

test("DC-64 子模块的 .git 是一个文件：不是源码，不能写成「源码上次改动」", () => {
  const p = project("outer");
  assert.notEqual(rel(p.file), "outer/sub/.git");
  assert.ok(Date.now() - p.changed > 200 * DAY, "源码 300 天没动，只是更新过子模块");
});

test("DC-65 子模块里有读不到的文件夹：日期也不能当真（DC-07）", async () => {
  const at = join(disk, "outer", "sub");
  const flagged = { call: async (...a) => {
    const r = await tools.call(...a);
    for (const m of r.tables?.linked?.rows ?? []) if (m.path === at) m.measures.all.unread_folders = 1;
    return r;
  } };
  const r = await look({ tools: flagged, scan });
  assert.equal(r.projects.find((p) => p.path === join(disk, "outer")).blind, true, "子模块里的改动算这个项目的，读不到就不知道");
});

test("DC-07 项目里有读不到的文件夹：日期不能当真", async () => {
  // Linux 上真的读不到时，程序在里面数得到（见报告）；Windows 上用管理员身份跑测试时造不出来
  const at = join(disk, "closed");
  const flagged = { call: async (...a) => {
    const r = await tools.call(...a);
    for (const p of r.tables.projects.rows) if (p.path === at) p.measures.all.unread_folders = 1;
    return r;
  } };
  assert.equal(isIdle(project("closed", await look({ tools, scan, under: at })), HALF_A_YEAR), true, "对照：读得到时是很久没动");
  assert.equal(isIdle(project("closed", await look({ tools: flagged, scan, under: at })), HALF_A_YEAR), false);
});

test("DC-09 路径里名字重复时，不能把源码也排除掉", () => {
  assert.equal(Math.round((Date.now() - project("app").changed) / DAY), 0, "src/app/target/new.rs 是今天写的");
});

// -------------------------------------------------------------------- 出错、显示、导出、文字

/** 有一个文件夹取不到的后端：监控时刚被删掉的，或者 Linux 上名字里有反斜杠的。 */
const broken = (path, count = () => {}) => ({ call: async (name, args, o) => {
  count();
  if (name === "list_children" && args.path === path) throw new Error("not in the scan");
  return tools.call(name, args, o);
} });

test("DC-67 导出的清单：界面上写着「不一定准」的日期，清单里也要写明", () => {
  // 清单常在表格里按「多久以前」排了再挑，看不到界面上那一句
  const p = project("closed");
  const text = (blind) => listAsCsv([{ project: { ...p, blind }, items: p.items }], []);
  assert.doesNotMatch(text(false), /不一定准/);
  assert.match(text(true), /不一定准/, text(true));
});

test("DC-15 主仓库的工作树清单取不到，不连累别的", async () => {
  const under = join(disk, "trees", "main", "feature");
  const all = await look({ tools, scan, under });
  assert.equal(project("trees/main/feature", all).link, "worktree", "对照：主仓库在范围外面，清单另外取");
  const r = await look({ tools: broken(join(disk, "trees", "main", ".git", "worktrees")), scan, under }).catch((e) => assert.fail(`整个查找失败：${e.message}`));
  assert.ok(sure("trees/main/feature/node_modules", r));
});

test("DC-15 第二页取不到：整个算没有查成，不给一半，也不再接着问", async () => {
  let calls = 0;
  const half = { call: async (name, args, o) => {
    if (++calls > 1) throw new Error("ask again");
    return { ...(await tools.call(name, args, o)), next: "还有" };
  } };
  await assert.rejects(look({ tools: half, scan }), /ask again/);
  const then = calls;
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(calls, then, `又问了 ${calls - then} 次`);
});

test("DC-21 Linux、macOS 的名字里可以有换行和反斜杠，上级和名字不能算错", () => {
  assert.equal(parentOf("/home/lenny/第一行\n第二行/target"), "/home/lenny/第一行\n第二行");
  assert.equal(nameOf("/home/lenny/we\\ird"), "we\\ird");
  assert.equal(parentOf("/home/lenny/we\\ird"), "/home/lenny");
  assert.equal(parentOf("C:\\a\\b"), "C:\\a", "Windows 的照旧");
});

test("DC-16 会丢什么：各工具文档写明要留的、只有这里有的，都要说到", () => {
  const lost = Object.fromEntries(KINDS.map((k) => [k.id, k.lost]));
  assert.match(lost.gradle, /mapping|混淆|符号/, "R8 的 mapping.txt：每次构建都覆盖，已发布的版本要靠它看崩溃");
  assert.match(lost.dart, /symbols|混淆|符号/, "--split-debug-info 的符号文件");
  assert.match(lost.vs, /launch\.vs\.json|调试配置/, ".vs 里手写的 launch.vs.json、tasks.vs.json");
  assert.match(lost.cmake, /数据|结果|日志/, "程序在 build 里运行时写的结果");
  assert.match(lost.dotnet, /dll|库/i, "手工放进 bin 引用的 DLL");
  for (const id of ["node", "venv", "vendor", "dotnet"]) assert.match(`${lost[id]}`, /正在|服务|网站/, `${id}：正在用它跑的程序、网站会停（Linux、macOS 上占用着也删得掉）`);
  assert.doesNotMatch(lost.unreal, /^没有已知的/, "Intermediate/ProjectFiles 里有 .vcxproj.user 的调试设置");
});

test("DC-18 看不见的字都写出来，和程序自己的名单一致", () => {
  // crates/sk-core/src/plugins/manifest.rs 的 invisible()
  const hidden = [0x34f, 0x115f, 0x1160, 0x17b4, 0x180e, 0x200c, 0x200d, 0x3164, 0xfe0f, 0xffa0, 0xfff9, 0xe0041];
  assert.deepEqual(hidden.filter((c) => visible(`a${String.fromCodePoint(c)}b`) === `a${String.fromCodePoint(c)}b`).map((c) => c.toString(16)), []);
});

test("DC-19 CSV：全角的符号、换行开头的也会被当成公式", () => {
  const kind = KINDS[0];
  const row = (name) => listAsCsv(choose([{ name, path: "C:\\x", changed: null, around: null, items: [{ path: "C:\\x\\node_modules", kind, size: 1, proof: {}, notes: [] }] }], NO_FILTER), []).split("\r\n")[1];
  for (const name of ["＝1+2", "＋1", "－1", "＠SUM(1)", "\n=1+2"]) assert.match(row(name), /^"?'/, JSON.stringify(name));
});

test("DC-58 CSV：用分号当分隔符的地区，名字里的分号会把后面拆成单独一格，也不能成公式", () => {
  // （Excel 双击打开 CSV 时，用系统的列表分隔符，德国、法国等是分号；引号只有在格子开头才算）
  const kind = KINDS[0];
  const row = (name) => listAsCsv(choose([{ name, path: `C:\\x\\${name}`, changed: null, around: null, items: [{ path: `C:\\x\\${name}\\node_modules`, kind, size: 1, proof: {}, notes: [] }] }], NO_FILTER), []).split("\r\n")[1];
  for (const name of ["a;=1+2;b", ";=1+2;", "a; +1;b"]) {
    const cells = row(name).split(";");
    assert.ok(cells.length > 1, "对照：分号还在");
    assert.ok(!cells.some((c) => /^\s*[=+\-@＝＋－＠]/.test(c)), `${name} 拆成了 ${JSON.stringify(cells.slice(0, 3))}`);
  }
});

// -------------------------------------------------------------------- README（打进包里，签了名就改不了）

test("DC-73 README 里说会写出清理命令的缓存，真的有命令；种类数和代码一样；两种语言说的是同一些", { skip: !existsSync(join(PLUGIN, "README.md")) && "还没有 README" }, () => {
  const [en, zh] = ["README.md", "README.zh-CN.md"].map((n) => readFileSync(join(PLUGIN, n), "utf8"));
  const named = [en.match(/caches that projects share \(([^)]+)\)/)?.[1], zh.match(/共用的缓存（([^）]+)）/)?.[1]].map((s) => s.replace(/[…等]/g, "").split(/[,、]/).map((x) => x.trim()).filter(Boolean));
  assert.deepEqual(...named);
  // 稳定版的 cargo 没有清理下载缓存的命令，caches.js 里也写着没有
  const none = named[0].filter((n) => CACHES.filter((c) => c.title.toLowerCase().startsWith(n.toLowerCase())).every((c) => !c.commands.length));
  assert.deepEqual(none, [], "这几个没有自己的清理命令");
  assert.deepEqual([en.match(/: (\d+) kinds/)?.[1], zh.match(/等 (\d+) 种/)?.[1]].map(Number), [KINDS.length, KINDS.length]);
});

test("DC-76 Mac 上的程序（.app）不管放在哪，里面带着的 node_modules、虚拟环境都是它的一部分", () => {
  // 在 /Applications 里的一直挡得住；放在用户自己的「应用程序」、「下载」、外接盘上的也要挡
  for (const at of ["/Applications", "~/Applications", "~/Downloads", "/Volumes/disk/tools"]) {
    for (const inside of ["Helper.app/Contents/Resources/server/node_modules", "Lab.app/Contents/Resources/venv", "Player.app/Contents/Resources/app.nw/node_modules"]) assert.ok(isInstalled(`${at}/${inside}`), `${at}/${inside}`);
  }
  // 对照：自己写的项目照样要列，名字里有 .app 也一样
  for (const mine of ["~/code/web/node_modules", "~/code/my.app/node_modules", "~/code/my.app/ios/Pods"]) assert.ok(!isInstalled(mine), mine);
});

test("DC-77 外面像个程序的文件夹：程序不会自带的那几类照样列；版本库里的包旁边放着一个工具，也照样列", async () => {
  const at = join(work.dir, "besides");
  const f = writer(at);
  const put = (path, ...names) => names.forEach((n) => f(`${path}/${n}`, 10, 200));
  // 放项目的文件夹里直接放着程序文件，下面的项目没有版本库
  put("code", "ffmpeg.exe", "avcodec.dll", "tool/Cargo.toml", "tool/target/CACHEDIR.TAG", "game/CMakeLists.txt", "game/build/CMakeCache.txt", "game/build/CMakeFiles/x");
  f("code/tool/target/debug/a.rlib", BIG, 200);
  f("code/game/build/a.obj", BIG, 200);
  // 一个仓库里的一个包，旁边放着用到的小工具；版本库在仓库的根
  put("mono", ".git/HEAD", "package.json", "apps/server/package.json", "apps/server/nssm.exe");
  f("mono/apps/server/node_modules/x/x.js", BIG, 200);
  // 对照：程序自带的，照旧拿不准
  put("Apps/Foo", "Foo.exe", "Foo.dll", "server/package.json");
  f("Apps/Foo/server/node_modules/x/x.js", BIG, 200);
  const { scan_id } = await tools.call("scan", { paths: [at] });
  const r = await look({ tools, scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id) });
  await tools.call("close_scan", { scan_id });
  const way = (i) => i.path.slice(at.length + 1).replaceAll("\\", "/");
  assert.ok(r.unsure.some((i) => way(i) === "Apps/Foo/server/node_modules"), "对照");
  assert.deepEqual(r.projects.flatMap((p) => p.items.map(way)).sort(), ["code/game/build", "code/tool/target", "mono/apps/server/node_modules"]);
});

test("DC-78 用户文件夹自己是一个版本库（拿它管配置文件）时，便携程序自带的依赖照样拿不准", async () => {
  const at = join(work.dir, "dotfiles");
  const home = join(at, "lenny");
  const f = writer(home);
  for (const n of [".git/HEAD", ".gitconfig"]) f(n, 10, 1);
  // NW.js 做的程序：package.json 就在 .exe 旁边
  for (const n of ["Player.exe", "nw.dll", "icudtl.dat", "package.json"]) f(`Apps/Player/${n}`, 10, 200);
  f("Apps/Player/node_modules/x/x.js", BIG, 200);
  const { scan_id } = await tools.call("scan", { paths: [at] });
  const { hide, show } = asHome(home);
  const hidden = { call: async (name, args, o) => hide(await tools.call(name, show(args), o)) };
  const r = await look({ tools: hidden, scan: hide((await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id)) });
  await tools.call("close_scan", { scan_id });
  assert.deepEqual(r.projects.flatMap((p) => p.items.map((i) => i.path)), [], "用户文件夹里的东西不都是有人在做的");
  assert.equal(r.unsure.length, 1);
});
