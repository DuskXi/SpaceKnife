// 「开发者清理」插件的识别：真的扫描引擎扫一棵假项目树，插件的查找流程从头跑一遍。
//   node --test tests/plugins/dev-cleanup/core.test.mjs
// 要先编出 spaceknife-cli（见 tools.mjs）。SK_TEST_WORK：假项目建在哪。

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { asHome } from "./review-page.mjs";
import { startTools } from "./tools.mjs";
import { cloudIn, makeTree, workFolder, writer } from "./tree.mjs";

const WEB = "../../../plugins/spaceknife.dev-cleanup/web/core";
const { look } = await import(`${WEB}/look.js`);
const { QUESTION, SMALLEST } = await import(`${WEB}/ask.js`);
const { DOUBTS, KINDS } = await import(`${WEB}/kinds.js`);
const paths = await import(`${WEB}/paths.js`);
const { choose, isIdle, byKind, lastWork, NO_FILTER, DAY } = await import(`${WEB}/choose.js`);
const { AGES, boxOf, byAge, dots, roomOf } = await import(`${WEB}/figures.js`);
const { aboutProjects } = await import(`${WEB}/about.js`);
const { pythonIn, redoOf } = await import(`${WEB}/redo.js`);
const { placeText } = await import(`${WEB}/words.js`);
const { listAsCsv, cachesAsCsv } = await import(`${WEB}/csv.js`);
const { setLanguage, t, ago, size } = await import(`${WEB}/i18n.js`);
const { en } = await import(`${WEB}/en.js`);

let work, disk, tools, scan, result;
const rel = (path) => path.slice(disk.length + 1).replaceAll("\\", "/");
const project = (name) => result.projects.find((p) => rel(p.path) === name);
const sure = () => result.projects.flatMap((p) => p.items.map((i) => rel(i.path)));
const unsure = (path) => result.unsure.find((i) => rel(i.path) === path);
const kindOf = (path) => result.projects.flatMap((p) => p.items).find((i) => rel(i.path) === path)?.kind.id;
const days = (at) => Math.round((Date.now() - at) / 86400_000);

before(async () => {
  work = workFolder();
  disk = join(work.dir, "disk");
  makeTree(disk);
  tools = await startTools(join(work.dir, "home"), cloudIn(work.dir, join(disk, "cloud")));
  const { scan_id } = await tools.call("scan", { paths: [disk] });
  scan = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  result = await look({ tools, scan });
});
after(async () => {
  await tools?.stop();
  work?.remove();
});

test("每一类都凭旁边或里面的东西认出来", () => {
  const expected = {
    "code/web-app/node_modules": "node", "code/web-app/.next": "web", "code/old-app/node_modules": "node",
    "code/rust-tool/target": "rust", "code/rust-tool/.trees/feature/target": "rust", "code/rust-tool/libs/sub/target": "rust", "builds/cargo-out": "rust",
    "code/py-app/.venv": "venv", "code/py-app/pkg/__pycache__": "pycache", "code/py-env/env": "venv",
    "code/cmake-app/build": "cmake", "code/cmake-vs/out/build/x64-Debug": "cmake",
    "code/net/bin": "dotnet", "code/net/obj": "dotnet", "code/unity/Library": "unity", "code/ue/Intermediate": "unreal",
    "code/php/vendor": "vendor", "code/go-app/vendor": "vendor", "code/gradle-app/app/build": "gradle", "code/java/target": "jvm",
    "code/nolock/node_modules": "node", "mono/packages/a/node_modules": "node", "code/x & !y; (z) #1/node_modules": "node",
    "资料/build/inner-app/node_modules": "node", "cloud/notes-app/node_modules": "node",
  };
  assert.deepEqual(sure().sort(), Object.keys(expected).sort());
  for (const [path, kind] of Object.entries(expected)) assert.equal(kindOf(path), kind, path);
});

test("说得出凭什么认的", () => {
  const proof = (path) => result.projects.flatMap((p) => p.items).find((i) => rel(i.path) === path).proof;
  assert.deepEqual(proof("code/rust-tool/target"), { inside: ["CACHEDIR.TAG"] });
  assert.deepEqual(proof("code/java/target"), { beside: ["pom.xml"], inside: ["classes"] });
  assert.deepEqual(proof("builds/cargo-out"), { inside: [".rustc_info.json"] });
  assert.deepEqual(proof("code/unity/Library"), { beside: ["Assets", "ProjectSettings"], inside: ["ArtifactDB"] });
  assert.deepEqual(proof("code/py-app/pkg/__pycache__"), {});
});

test("没有旁证、但在项目里的，放在「拿不准」里并说明原因", () => {
  assert.deepEqual(result.unsure.map((i) => rel(i.path)).sort(), ["code/editable/.venv", "code/icons/build", "code/mixed/target", "code/py-list/env", "code/vs/.vs", "code/odd/target", "code/web-app/dist", "tools/some-tool"].sort());
  for (const i of result.unsure) assert.ok(i.doubt?.[0], i.path);
  assert.match(unsure("code/odd/target").doubt[0], /cargo/);
  const editable = unsure("code/editable/.venv");
  assert.deepEqual(editable.doubt[1].names, ["src"], "先说里面多了什么");
  assert.deepEqual(editable.notes, [[DOUBTS.repository, { name: "src/mine" }]]);
  assert.deepEqual(unsure("code/mixed/target").doubt, [DOUBTS.extra, { names: ["照片"] }]);
  assert.deepEqual(unsure("code/vs/.vs").doubt, [DOUBTS.yours, { names: ["launch.vs.json"] }]);
  assert.deepEqual(unsure("code/py-list/env").doubt, [DOUBTS.list]);
  assert.equal(unsure("tools/some-tool").project, null);
});

test("不该认的哪里都不出现", () => {
  const all = [...sure(), ...result.unsure.map((i) => rel(i.path))];
  for (const no of ["资料/build", "资料/target", "code/in-place", "code/venv-in-place", "code/scripts/build", "code/stuff", "code/library", "code/small", "somewhere", "code/ue/Saved", "code/cmake-vs/out/build/x64-Debug/", "Users", "Downloads"]) {
    assert.deepEqual(all.filter((p) => (no.endsWith("/") ? p.startsWith(no) : p === no || (p.startsWith(`${no}/`) && p !== "资料/build/inner-app/node_modules"))), [], no);
  }
  // 认出来的里面的，不另外列
  assert.ok(!all.some((p) => p.startsWith("code/web-app/node_modules/")));
});

test("归到最近的有标志的上级；一个仓库里的几个项目写明是哪个仓库的", () => {
  assert.deepEqual(project("code/web-app").items.map((i) => rel(i.path)).sort(), ["code/web-app/.next", "code/web-app/node_modules"]);
  assert.equal(project("code/gradle-app/app").items.length, 1);
  assert.equal(project("mono/packages/a").name, "mono/packages/a");
  assert.equal(rel(project("mono/packages/a").repository), "mono");
  assert.equal(project("code/py-app").items.length, 2);
  const p = project("code/net");
  assert.equal(p.size, p.items.reduce((n, i) => n + i.size, 0));
  assert.equal(project("builds/cargo-out").alone, true);
});

test("git 工作树标出来；分不清是不是子模块时也照实说", () => {
  assert.equal(project("code/rust-tool").link, null);
  assert.equal(project("code/rust-tool/.trees/feature").link, "worktree");
  assert.equal(project("code/rust-tool/libs/sub").link, "linked");
});

test("要付出的代价：没有锁文件、没有依赖清单时写出来", () => {
  const notes = (path) => result.projects.flatMap((p) => p.items).find((i) => rel(i.path) === path).notes;
  assert.match(notes("code/nolock/node_modules")[0][0], /锁文件/);
  assert.deepEqual(notes("code/web-app/node_modules"), []);
  assert.deepEqual(notes("mono/packages/a/node_modules"), [], "锁文件在仓库的根上");
  assert.deepEqual(notes("code/py-app/.venv"), []);
});

test("共用的缓存另列，不进项目", () => {
  assert.deepEqual(result.caches.map((c) => [rel(c.path), c.cache.id]).sort(), [["Users/lenny/.cargo/registry", "cargo"], ["Users/lenny/AppData/Local/Packages/Linux/LocalState/ext4.vhdx", "wsl"], ["Users/lenny/AppData/Local/npm-cache", "npm"]].sort());
});

test("只看一个文件夹", async () => {
  const r = await look({ tools, scan, under: join(disk, "code", "net") });
  assert.deepEqual(r.projects.map((p) => rel(p.path)), ["code/net"]);
  const inside = await look({ tools, scan, under: join(disk, "code", "rust-tool", ".trees") });
  assert.equal(inside.projects[0].link, "worktree", "主仓库在这个文件夹外面，照样认得出是工作树");
});

test("范围本身在一个叫 build 的文件夹里面，里面的项目照样找得到", async () => {
  const at = join(disk, "资料", "build", "inner-app");
  const one = await look({ tools, scan, under: at });
  assert.deepEqual(one.projects.flatMap((p) => p.items.map((i) => rel(i.path))), ["资料/build/inner-app/node_modules"]);
  const { scan_id } = await tools.call("scan", { paths: [at] });
  const root = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  const two = await look({ tools, scan: root });
  assert.deepEqual(two.projects.map((p) => p.path), [at], "扫描的根自己就是那个项目");
});

test("源码多久没动：不算生成的、git 自己的和里面的工作树", async () => {
  const web = project("code/web-app");
  assert.equal(days(web.changed), 200, "node_modules、.next 是刚写的，不算源码的");
  assert.equal(days(web.made), 0);
  assert.equal(days(lastWork(web)), 0, "……但刚装过、刚编过，不算很久没动");
  assert.equal(days(lastWork(project("code/old-app"))), 200);
  assert.equal(days(project("code/rust-tool").changed), 40, "里面的工作树昨天改过，不算");
  assert.equal(days(project("code/rust-tool/.trees/feature").changed), 0);
  assert.equal(days(project("code/x & !y; (z) #1").changed), 90, "名字里有查询语法的字符");
  assert.equal(days(project("builds/cargo-out").changed), 100, "不在项目里的：它自己上次写入");
  const a = project("mono/packages/a");
  assert.equal(days(a.changed), 300);
  assert.equal(days(a.around), 1);
  assert.equal(days(lastWork(a)), 1, "仓库昨天还在改：不算很久没动");
  assert.equal(lastWork({ last: undefined }), null);
});

test("一百多个文件都是刚生成的：源码的日期照样找得到", async () => {
  const lots = join(work.dir, "lots");
  const f = writer(lots);
  const project = (name, days) => {
    f(`${name}/Cargo.toml`, 10, days);
    f(`${name}/src/main.rs`, 10, days);
    f(`${name}/target/CACHEDIR.TAG`);
    f(`${name}/target/debug/big.rlib`, 1_200_000);
    for (let i = 0; i < 120; i++) f(`${name}/target/debug/deps/${i}.o`);
  };
  project("plain", 40);
  project("named", 40);
  f("named/src/target/mod.rs", 10, 5); // 名叫 target 的源码
  project("cmake", 40); // 产物的名字不在表里
  f("cmake/CMakeLists.txt", 10, 40);
  f("cmake/out-x64/CMakeCache.txt");
  f("cmake/out-x64/CMakeFiles/x");
  for (let i = 0; i < 120; i++) f(`cmake/out-x64/${i}.obj`, 12_000);
  const { scan_id } = await tools.call("scan", { paths: [lots] });
  const r = await look({ tools, scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id) });
  for (const p of r.projects) assert.deepEqual([days(p.last), days(lastWork(p))], [0, 0], p.name);
  assert.deepEqual(Object.fromEntries(r.projects.map((p) => [p.name, days(p.changed)])), { plain: 40, named: 5, cmake: 40 });
  assert.ok(r.projects.find((p) => p.name === "named").file.endsWith("mod.rs"));
  await tools.call("close_scan", { scan_id });
});

test("由云盘同步的标出来，不为它多问", { skip: process.platform === "darwin" && "macOS 上造不出来" }, async () => {
  const where = result.projects.map((p) => [rel(p.path), p.items[0].place]).filter(([, place]) => placeText(place));
  assert.deepEqual(where.map(([path]) => path), ["cloud/notes-app"]);
  assert.equal(placeText(where[0][1])[0], "由 Nextcloud 同步");
  const inside = await look({ tools, scan, under: join(disk, "cloud", "notes-app") });
  assert.deepEqual(inside.projects[0].items[0].place.sync, ["Nextcloud"]);
  assert.equal(placeText({ sync: ["a cloud service"] })[0], "由云盘程序同步");
  assert.match(placeText({ sync: [], drive: "lan" })[1], /那台服务器/);
  assert.equal(placeText({ sync: [], drive: "other" }), null, "不知道在哪的不说");
  assert.equal(placeText(null), null);
});

test("用户文件夹写成 ~（默认就是）：范围在它外面、就是它、在它里面，找到的都一样", async () => {
  const home = join(disk, "code");
  const { hide, show } = asHome(home);
  const hidden = { call: async (name, args, o) => hide(await tools.call(name, show(args), o)) };
  const all = (r) => [...r.projects.flatMap((p) => p.items.map((i) => [i.path, p.path, p.link, placeText(i.place)?.[0] ?? ""])), ...r.unsure.map((i) => [i.path, "拿不准", i.doubt[0]])].map((x) => x.join(" | ")).sort();
  for (const under of [null, disk, home, join(home, "web-app"), join(home, "rust-tool", ".trees")]) {
    const plain = await look({ tools, scan, under });
    const r = await look({ tools: hidden, scan: hide(scan), under: under && hide(under) });
    assert.ok(all(plain).length > 0);
    assert.deepEqual(all(r), hide(all(plain).map((line) => line.split(" | "))).map((x) => x.join(" | ")).sort(), `范围：${under ?? "整个扫描"}`);
  }
  // 详情也一样
  const [plain, r] = [await look({ tools, scan }), await look({ tools: hidden, scan: hide(scan) })];
  const [aboutPlain, about] = [aboutProjects({ tools, scan, out: plain }), aboutProjects({ tools: hidden, scan: hide(scan), out: r })];
  for (const p of plain.projects) {
    const [a, b] = [await aboutPlain(p), await about(r.projects.find((x) => x.path === hide(p.path)))];
    const of = (x, from) => ({ ...x, folders: Object.fromEntries([...x.folders].map(([path, f]) => [path.slice(from.length), f])) });
    assert.deepEqual(of(b, hide(p.path)), hide(of(a, p.path)), p.path);
  }
});

/** 一个项目写出来的样子，不含找到的东西。 */
const aboutIt = ({ items, size, ...p }) => p;

test("从哪一层看进去都一样：项目和仓库在范围外面时，名字、日期、是不是工作树，和看整个扫描时相同", async () => {
  let seen = 0;
  const same = async (of, home) => {
    const { hide } = asHome(home);
    const hidden = { call: async (name, args, o) => hide(await tools.call(name, asHome(home).show(args), o)) };
    const all = await look({ tools: hidden, scan: hide(of.scan) });
    const folders = new Set();
    for (const i of [...all.projects.flatMap((p) => p.items), ...all.unsure]) for (let at = i.path; at && at !== hide(of.disk) && at !== "~"; at = paths.parentOf(at)) folders.add(at);
    for (const under of folders) {
      const r = await look({ tools: hidden, scan: hide(of.scan), under });
      for (const p of r.projects) assert.deepEqual(aboutIt(p), aboutIt(all.projects.find((x) => x.path === p.path)), `${under} 里的 ${p.path}`), seen++;
      for (const i of r.unsure) assert.equal(i.project, all.unsure.find((x) => x.path === i.path).project, `${under} 里的 ${i.path}`);
    }
  };
  await same({ scan, disk }, join(work.dir, "nobody"));
  await same({ scan, disk }, join(disk, "code"));
  await same({ scan, disk }, join(disk, "mono", "packages")); // 仓库在用户文件夹外面，项目在里面
  assert.ok(seen > 100, `只比了 ${seen} 个`);
});

test("工具写了 *.sln 的文件夹，不是它自己的项目", async () => {
  const loose = join(work.dir, "loose");
  const f = writer(loose);
  f("app/build.gradle", 10, 1);
  f("app/build/classes/a.class", 10, 300);
  f("app/build/App.sln", 10, 300);
  f("app/build/a.jar", 1_200_000, 300);
  f("app/dist/App.sln", 10, 300);
  f("app/dist/a.zip", 1_200_000, 300);
  f("nobody/build/App.sln", 10, 300); // 哪个项目也不在
  f("nobody/build/a.bin", 1_200_000, 300);
  f("nuke/.git/HEAD", 10, 300);
  f("nuke/build/_build.csproj", 10, 300); // 真的项目，也叫 build
  f("nuke/build/obj/project.assets.json", 10, 300);
  f("nuke/build/obj/Debug/a.dll", 1_200_000, 300);
  const { scan_id } = await tools.call("scan", { paths: [loose] });
  const its = (await tools.call("list_scans")).scans.find((x) => x.scan_id === scan_id);
  const name = (path) => path.slice(loose.length + 1).replaceAll("\\", "/");
  for (const under of [null, join(loose, "app"), join(loose, "app", "build")]) {
    const app = (await look({ tools, scan: its, under })).projects.find((p) => name(p.path) === "app");
    assert.deepEqual(app?.items.map((i) => name(i.path)), ["app/build"], `范围：${under}`);
    assert.equal(days(app.last), 1, `范围：${under}`);
  }
  const r = await look({ tools, scan: its });
  assert.deepEqual(r.projects.map((p) => name(p.path)).sort(), ["app", "nuke/build"]);
  assert.deepEqual(r.unsure.map((i) => [name(i.path), name(i.project)]), [["app/dist", "app"]]);
  assert.equal(name((await look({ tools, scan: its, under: join(loose, "app", "dist") })).unsure[0].project), "app");
});

test("范围外面的项目问不成时，日期写不知道，不拿生成的东西的日期顶替", async () => {
  const under = join(disk, "mono", "packages", "a", "node_modules");
  const failing = { call: async (name, args, o) => {
    if (name === "survey" && args.path !== under) throw new Error("the question is too large");
    return tools.call(name, args, o);
  } };
  const r = await look({ tools: failing, scan, under });
  assert.deepEqual(r.projects.map((p) => [rel(p.path), p.blind, isIdle(p, 0)]), [["mono/packages/a", true, false]]);
  assert.deepEqual([r.projects[0].missing, r.projects[0].changed, r.projects[0].file, r.projects[0].last], ["failed", null, null, null], "不拿 node_modules 的日期顶替");
  assert.equal((await look({ tools, scan, under })).projects[0].blind, false, "对照：问得成");
  // 停下来的不算问不成
  const stop = new AbortController();
  const stopped = { call: async (name, args, o) => {
    if (args.path !== under) stop.abort(new Error("停"));
    o.signal.throwIfAborted();
    return tools.call(name, args, o);
  } };
  await assert.rejects(look({ tools: stopped, scan, under, signal: stop.signal }), /停/);
});

test("不管有多少项目，都只问一次；答复分几页时取全", async () => {
  const lots = join(work.dir, "count");
  const f = writer(lots);
  for (let i = 0; i < 40; i++) {
    f(`p${i}/CMakeLists.txt`);
    f(`p${i}/build/CMakeCache.txt`);
    f(`p${i}/build/CMakeFiles/x`);
    f(`p${i}/build/a.obj`, 1_200_000);
    f(`p${i}/dist/a.js`, 1_200_000);
  }
  const { scan_id } = await tools.call("scan", { paths: [lots] });
  const many = (await tools.call("list_scans")).scans.find((x) => x.scan_id === scan_id);
  tools.calls.length = 0;
  const one = await look({ tools, scan: many });
  assert.deepEqual([one.projects.length, one.unsure.length, one.cut], [40, 40, null]);
  assert.deepEqual(tools.calls.map((c) => c.name), ["survey"]);
  // 每页只给几行：取到没有为止，结果一样
  const small = { call: (name, args, o) => tools.call(name, args.tables ? { ...args, tables: Object.fromEntries(Object.entries(args.tables).map(([k, x]) => [k, { ...x, limit: 7 }])) } : args, o) };
  tools.calls.length = 0;
  const pages = await look({ tools: small, scan: many });
  assert.ok(tools.calls.length > 5 && tools.calls.every((c) => c.name === "survey"), "40 行，一页 7 行");
  assert.deepEqual(pages, one);
  await tools.call("close_scan", { scan_id });
});

test("没给全的：少了哪一栏写明；会把结论说错的，不当成能重新生成，日期写不知道", async () => {
  /** 程序说这几张表没给全；`less` 再去掉这几张表的行。 */
  const cutting = (names, less = []) => look({ scan, tools: { call: async (name, args, o) => {
    const r = await tools.call(name, args, o);
    for (const n of names) if (r.tables?.[n]) r.tables[n].cut = true;
    for (const n of less) if (r.tables?.[n]) r.tables[n].rows = [];
    return r;
  } } });
  const count = (r) => [r.projects.flatMap((p) => p.items).length, r.unsure.length];
  assert.equal(result.cut, null);
  assert.deepEqual((await cutting(["unsure"])).cut, { projects: false, unsure: true, caches: false, dates: false });
  assert.deepEqual((await cutting(["cache"])).cut, { projects: false, unsure: false, caches: true, dates: false });
  // 产物没给全：认不出来的也可能在少掉的里面
  const made = await cutting(["made"]);
  assert.deepEqual([made.cut, ...count(made)], [{ projects: true, unsure: true, caches: false, dates: false }, ...count(result)]);
  // 里面有没有别人的东西没查完：没找到不等于没有
  const all = result.projects.flatMap((p) => p.items);
  const guest = await cutting(["guest"]);
  assert.deepEqual(count(guest), [0, result.unsure.length + all.length]);
  const neighbour = await cutting(["neighbour"]);
  const left = neighbour.projects.flatMap((p) => p.items).map((i) => i.kind.id);
  assert.ok(left.includes("node") && !left.some((id) => ["cmake", "gradle", "jvm", "unity"].includes(id)), `依赖里本来就都是别人的项目，另外几类要问：${left}`);
  assert.ok(neighbour.unsure.some((i) => i.doubt[0] === DOUBTS.unchecked));
  // 真的找到了的，照样说是哪一个
  assert.ok(guest.unsure.some((i) => [i.doubt, ...i.notes].some((d) => d[0] === DOUBTS.repository)));
  // 子模块没给全，或者项目的那一行没给：日期不知道
  const linked = await cutting(["linked"], ["linked"]);
  assert.ok(linked.projects.every((p) => p.blind && p.missing === "cut" && !isIdle(p, 0)));
  assert.deepEqual(linked.cut, { projects: false, unsure: false, caches: false, dates: true });
  assert.ok((await cutting(["projects"], ["projects"])).projects.filter((p) => !p.alone).every((p) => p.blind && p.missing === "cut"));
});

test("详情：占多少、清单、锁文件、最大的几样；问得不多", async () => {
  const about = aboutProjects({ tools, scan, out: result });
  const of = (name) => about(project(name));
  tools.calls.length = 0;
  const web = await of("code/web-app");
  assert.ok(tools.calls.length <= 8, `${tools.calls.length} 次`);
  assert.equal(await of("code/web-app"), web, "问过的记住");
  assert.deepEqual([web.control, web.lists, web.exact.map((x) => x.name)], [null, ["package.json"], ["package-lock.json"]]);
  assert.equal(web.parts.made, project("code/web-app").size);
  assert.equal(web.parts.doubtful, unsure("code/web-app/dist").size);
  const modules = web.folders.get(join(disk, "code", "web-app", "node_modules"));
  assert.deepEqual([modules.redo.tool, modules.redo.commands, modules.largest[0].name], ["npm", ["npm install"], "lib"]);
  const a = await of("mono/packages/a");
  assert.equal(a.control, "git");
  const redo = [...a.folders.values()][0].redo;
  assert.deepEqual([redo.commands, rel(redo.where)], [["pnpm install"], "mono"], "锁文件在仓库的根上：在那里运行");
  assert.deepEqual((await of("code/net")).folders.get(join(disk, "code", "net", "bin")).targets, ["net9.0"]);
  assert.equal((await of("code/rust-tool")).control, "git");
  const bare = (await of("code/nolock")).folders.values().next().value;
  assert.equal(bare.redo, null, "看不出用的是哪个包管理器：不猜");
  assert.deepEqual([(await of("builds/cargo-out")).lists, (await of("builds/cargo-out")).control], [[], null]);
});

test("能停：停了以后不再取下一页", async () => {
  const stop = new AbortController();
  let n = 0;
  const paged = { call: async (name, args, o) => {
    if (++n === 2) stop.abort(new Error("停"));
    o.signal.throwIfAborted(); // （sk.tools 也是这样）
    return { ...(await tools.call(name, args.next ? { scan_id: args.scan_id, ...QUESTION } : args, o)), next: "还有" };
  } };
  await assert.rejects(look({ tools: paged, scan, signal: stop.signal }), /停/);
  assert.equal(n, 2);
});

// -------------------------------------------------------------------- 不用扫描的

test("命令：只写看得出来的；别人起的名字不平常就不写进命令", async () => {
  const kind = (id) => KINDS.find((k) => k.id === id);
  const redo = (id, path, project, files) => redoOf({ kind: kind(id), path }, project, {
    up: [project],
    has: async (at, name) => (files[at] ?? []).includes(name),
    first: async (at, name) => (files[at] ?? []).find((f) => f === name || (name.includes("*") && f.startsWith(name.split("*")[0]))) ?? null,
  });
  const P = "C:\\src\\app";
  assert.deepEqual((await redo("cmake", `${P}\\out\\x64`, P, { [P]: ["CMakeLists.txt"] })).commands, ["cmake -S . -B out/x64", "cmake --build out/x64"]);
  for (const odd of ["a & calc", "$(calc)", "a;b", "-x", "é", "a\u202eb", "`x`", "a'b"]) {
    assert.equal(await redo("cmake", `${P}\\${odd}`, P, { [P]: ["CMakeLists.txt"] }), null, odd);
    assert.equal(await redo("venv", `${P}\\${odd}`, P, { [P]: ["requirements.txt"] }), null, odd);
  }
  assert.equal(await redo("venv", `${P}\\.venv`, P, { [P]: ["requirements & calc.txt"] }), null);
  assert.deepEqual((await redo("venv", `${P}\\.venv`, P, { [P]: ["requirements-dev.txt", "requirements.txt"] })).commands, ["python -m venv .venv", ".venv\\Scripts\\python -m pip install -r requirements.txt"]);
  assert.deepEqual((await redo("venv", "/home/lenny/app/.venv", "/home/lenny/app", { "/home/lenny/app": ["requirements.txt"] })).commands, ["python3 -m venv .venv", ".venv/bin/python -m pip install -r requirements.txt"]);
  assert.equal((await redo("node", `${P}\\node_modules`, P, { [P]: ["package-lock.json"], [`${P}\\node_modules`]: [".modules.yaml"] })).tool, "pnpm", "里面的记录比锁文件准");
  assert.deepEqual((await redo("rust", `${P}\\target`, P, { [P]: ["Cargo.toml"], [`${P}\\target`]: ["release/"] })).commands, ["cargo build --release"]);
  assert.deepEqual((await redo("gradle", `${P}\\build`, P, { [P]: ["build.gradle", "gradlew.bat"] })).commands, [".\\gradlew build"]);
  assert.deepEqual([(await redo("tox", `${P}\\.tox`, P, { [P]: ["pyproject.toml"] })).by, (await redo("tox", `${P}\\.tox`, P, { [P]: ["tox.ini"] })).by, (await redo("tox", `${P}\\.nox`, P, { [P]: ["noxfile.py"] })).tool], [null, "tox.ini", "nox"], "没有看到的不说看到");
  for (const id of ["web", "pycache", "tools", "unity", "vs"]) assert.equal(await redo(id, `${P}\\x`, P, {}), null, id);
  assert.deepEqual(["a.cpython-312.pyc", "a.cpython-39.opt-1.pyc", "python3.11", "a.pyc", "python3"].map(pythonIn), ["3.12", "3.9", "3.11", null, null]);
});

test("放在用户自己的地方的程序：里面带着的放进「拿不准」；自己在做的不受影响", async () => {
  const at = join(work.dir, "programs");
  const f = writer(at);
  const node = (path) => (f(`${path}/package.json`), f(`${path}/node_modules/x/x.js`, 1_200_000));
  const venv = (path) => (f(`${path}/requirements.txt`), f(`${path}/venv/pyvenv.cfg`), f(`${path}/venv/Lib/x.py`, 1_200_000));
  const put = (path, ...names) => names.forEach((n) => f(`${path}/${n}`));
  put("Apps/服务", "Foo.exe", "Foo.dll"), node("Apps/服务/server");
  put("Apps/环境", "Foo.exe", "Foo.dll"), venv("Apps/环境");
  put("Apps/装的", "Foo.exe", "unins000.exe"), node("Apps/装的/server");
  put("Apps/单个", "Foo.exe"), node("Apps/单个");
  put("Apps/便携", "Foo.exe", "icudtl.dat"), node("Apps/便携/plugins/ext");
  put("home/foo.AppDir", "AppRun"), node("home/foo.AppDir/usr/lib/foo/server");
  // 这两处内置规则也可能认得，那就根本不列；认不得的，还有上面那些凭据
  put("Apps/VSCode", "Code.exe", "icudtl.dat"), node("Apps/VSCode/data/extensions/ext");
  put("home/squashfs-root", "AppRun"), node("home/squashfs-root/usr/lib/foo/server");
  // 自己在做的：是版本库；上面只是放着一个安装包；编译出来的程序
  put("dev/game", ".git/HEAD", "game.exe", "sdl.dll"), node("dev/game");
  put("dev", "setup.exe"), node("dev/site");
  put("dev/net", "App.csproj", "bin/Debug/App.dll"), f("dev/net/bin/Debug/App.exe", 1_200_000);
  put("dev/cmk", "CMakeLists.txt", "build/CMakeCache.txt", "build/CMakeFiles/x", "build/sdl.dll"), f("dev/cmk/build/app.exe", 1_200_000);
  const { scan_id } = await tools.call("scan", { paths: [at] });
  const all = await look({ tools, scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id) });
  await tools.call("close_scan", { scan_id });
  const way = (i) => i.path.slice(at.length + 1).replaceAll("\\", "/");
  assert.deepEqual(all.projects.flatMap((p) => p.items.map(way)).sort(), ["dev/cmk/build", "dev/game/node_modules", "dev/net/bin", "dev/site/node_modules"]);
  const isEither = (i) => /^(Apps\/VSCode|home\/squashfs-root)\//.test(way(i));
  assert.deepEqual(all.unsure.filter((i) => !isEither(i)).map(way).sort(), ["Apps/便携/plugins/ext/node_modules", "Apps/单个/node_modules", "Apps/服务/server/node_modules", "Apps/环境/venv", "Apps/装的/server/node_modules", "home/foo.AppDir/usr/lib/foo/server/node_modules"]);
  assert.ok(all.unsure.every((i) => i.doubt[0] === DOUBTS.program), "写明为什么");
  assert.equal(all.unsure.find((i) => way(i).startsWith("Apps/服务")).doubt[1].name, "服务", "是哪个程序");
});

test("盘、用户文件夹本身不算项目；装好的程序里的不看", () => {
  for (const p of ["C:\\", "~", "C:\\Users", "C:\\Users\\lenny", "/", "/home", "/home/lenny", "/Users/lenny", "/root"]) assert.ok(paths.isTooHigh(p), p);
  for (const p of ["C:\\src", "~\\app", "~/app", "C:\\Users\\lenny\\app", "/home/lenny/app", "/srv"]) assert.ok(!paths.isTooHigh(p), p);
  for (const p of ["C:\\Program Files\\nodejs\\node_modules", "~\\AppData\\Local\\Programs\\x\\node_modules", "/usr/lib/node_modules", "/opt/x/vendor", "~\\.pyenv\\versions\\x", "/home/lenny/.oh-my-zsh/x", "/Users/lenny/Library/Application Support/x/y", "/Applications/X.app/Contents/x", "~/Applications/X.app/Contents/x", "/Volumes/disk/X.app/Contents/x"]) assert.ok(paths.isInstalled(p), p);
  for (const p of ["D:\\Program Files Backup\\x", "~\\src\\app", "/home/lenny/usr/x", "/home/lenny/app/.claude/worktrees/x", "~/code/my.app/node_modules", "~/code/my.app/ios/Contents/x"]) assert.ok(!paths.isInstalled(p), p);
});

test("路径：上级、相对；名字怎么比", () => {
  // 两个都包着同一个文件夹的，谁在外面
  for (const [out, inner] of [["C:\\src", "C:\\src\\app"], ["C:\\Users", "~"], ["C:\\Users\\lenny", "~\\a"], ["~", "~\\a"], ["/", "~/a"], ["/srv", "/srv/a"]]) {
    assert.deepEqual([paths.isOuter(out, inner), paths.isOuter(inner, out)], [true, false], `${out} 和 ${inner}`);
  }
  assert.equal(paths.parentOf("C:\\a\\b"), "C:\\a");
  assert.equal(paths.parentOf("C:\\a"), "C:\\");
  assert.equal(paths.parentOf("C:\\"), null);
  assert.equal(paths.parentOf("/a"), "/");
  assert.equal(paths.parentOf("~\\a"), "~");
  assert.equal(paths.parentOf("~"), null);
  const at = (name, dir = false) => [{ name, dir }, "C:\\x"];
  assert.deepEqual([["App.CSPROJ", "*.csproj"], ["bin", "Bin"], ["requirements-dev.txt", "requirements*.txt"], [".csproj", "*.csproj"], ["bin2", "bin"]].map(([n, w]) => paths.fits(at(n)[0], w, at(n)[1])), [true, true, true, false, false]);
  assert.deepEqual([paths.fits({ name: "debug", dir: true }, "Debug/", "C:\\x"), paths.fits({ name: "debug" }, "Debug/", "C:\\x"), paths.fits({ name: "Bin" }, "bin", "/x")], [true, false, false], "末尾带 / 的只认文件夹；用 / 分隔的系统上一字不差");
  assert.equal(paths.parentOf("~/we\\ird/x"), "~/we\\ird");
  assert.equal(paths.isInside("/a/Bin", "/a/B"), false);
});

const kind = (id) => KINDS.find((k) => k.id === id);
const item = (path, id, bytes) => ({ path, kind: kind(id), size: bytes, files: 1, proof: { beside: ["package.json"] }, notes: [] });
const some = () => {
  const now = Date.now();
  return [
    { name: "new", path: "C:\\new", items: [item("C:\\new\\node_modules", "node", 500), item("C:\\new\\.next", "web", 50)], changed: now - 5 * DAY, around: null },
    { name: "old", path: "C:\\old", items: [item("C:\\old\\target", "rust", 300)], changed: now - 200 * DAY, around: null },
    { name: "part", path: "C:\\m\\part", items: [item("C:\\m\\part\\target", "rust", 100)], changed: now - 400 * DAY, around: now - 40 * DAY },
    { name: "what", path: "C:\\what", items: [item("C:\\what\\target", "rust", 200)], changed: null, around: null },
    { name: "soon", path: "C:\\soon", items: [item("C:\\soon\\target", "rust", 90)], changed: undefined, around: undefined },
  ].map((p) => ({ ...p, last: p.changed && Math.max(p.changed, p.around ?? 0) }));
};

test("筛选和排序；日期不知道的不算很久没动", () => {
  const list = (f) => choose(some(), { ...NO_FILTER, ...f }).map((c) => c.project.name);
  assert.deepEqual(list({}), ["new", "old", "what", "part", "soon"]);
  assert.deepEqual(list({ idle: 30 }), ["old", "part"]);
  assert.deepEqual(list({ idle: 90 }), ["old"], "part 所在的仓库 40 天前改过");
  assert.deepEqual(list({ kind: "web" }), ["new"]);
  assert.equal(choose(some(), { ...NO_FILTER, kind: "web" })[0].size, 50, "合计只算筛出来的");
  assert.deepEqual(list({ size: 200 }), ["new", "old", "what"]);
  assert.deepEqual(list({ sort: "idle" }), ["old", "part", "new", "what", "soon"]);
  assert.deepEqual(list({ sort: "name" }), ["new", "old", "part", "soon", "what"]);
  assert.equal(isIdle(some()[3], 0), false);
  assert.deepEqual(byKind(some()[0].items).map(([k, n]) => [k.id, n]), [["node", 500], ["web", 50]]);
});

test("图上的一段、一个框就是一个筛选", () => {
  const now = Date.now();
  const all = choose(some(), NO_FILTER, now);
  const names = (f) => choose(some(), { ...NO_FILTER, ...f }, now).map((c) => c.project.name);
  const { columns, unknown } = byAge(all, now);
  assert.deepEqual(columns.map((c) => c.n), [1, 0, 1, 0, 1, 0, 0]);
  assert.equal(unknown, 2, "日期不知道的不在图上，数出来");
  assert.deepEqual([columns[0].from, columns.at(-1).to, AGES.length], [0, Infinity, 8]);
  for (const c of columns) assert.equal(names({ idle: c.from, until: c.to }).filter((n) => c.from || !["what", "soon"].includes(n)).length, c.n, `${c.from}`);
  assert.deepEqual(names({ idle: 0, until: 7 }), ["new"], "只看最近的：日期不知道的不算");
  assert.deepEqual(names({ size: 100, most: 300 }), ["old", "what", "part"]);
  const figure = dots(all, now);
  assert.equal(figure.dots.length, 3);
  assert.deepEqual(boxOf(figure, [0, 1], [0, 1]), { idle: 0, until: Infinity, size: 0, most: Infinity }, "整张图：什么都不筛");
  const old = figure.dots.find((d) => d.c.project.name === "old");
  const box = boxOf(figure, [old.x - 0.02, old.x + 0.02], [0, 1]);
  assert.deepEqual(names(box), ["old"], "框住哪个就是哪个");
});

test("盘还剩多少：勾着的删掉以后约剩多少；不知道是哪块盘时只和这次扫描比", () => {
  const drive = { total: 1000, free: 200 };
  assert.deepEqual(roomOf({ all: 300, chosen: 100, scan: 700, drive }), { parts: [["chosen", 100], ["made", 200], ["rest", 500], ["free", 200]], whole: 1000, after: 300 });
  assert.deepEqual(roomOf({ all: 300, chosen: 0, scan: 700, drive: null }), { parts: [["chosen", 0], ["made", 300], ["rest", 400]], whole: 700, after: null });
  const old = roomOf({ all: 950, chosen: 950, scan: 990, drive }); // 扫描以后已经删过一些
  assert.equal(old.after, 1000, "不会比整块盘还大");
  assert.equal(Object.fromEntries(old.parts).rest, 0);
  assert.equal(Object.fromEntries(roomOf({ all: 10, chosen: 60, scan: 700, drive }).parts).made, 0, "勾了拿不准的，比列出来的还多");
});

test("CSV 没有查全时，最后一行写着", () => {
  for (const text of [listAsCsv([], [], true), cachesAsCsv([], true)]) assert.match(text.trimEnd().split("\r\n").at(-1), /没有查全/);
  for (const text of [listAsCsv([], []), cachesAsCsv([])]) assert.doesNotMatch(text, /没有查全/);
});

test("清单存成 CSV：引号、换行、会被当成公式的名字", () => {
  const p = some()[1];
  p.name = '=HYPERLINK("x")';
  p.items[0].path = 'C:\\a, "b"\\target';
  const doubt = { path: "C:\\odd\\dist", project: "C:\\odd", size: 7, notes: [], doubt: [DOUBTS.repository, { name: "x" }] };
  const csv = listAsCsv(choose([p], NO_FILTER), [doubt]);
  assert.ok(csv.startsWith("\ufeff项目,项目位置,文件夹,"));
  const lines = csv.trimEnd().split("\r\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith(`"'=HYPERLINK(""x"")",C:\\old,"C:\\a, ""b""\\target",`), lines[1]);
  assert.match(lines[2], /拿不准,里面还有版本库（x）/);
  assert.match(cachesAsCsv([{ path: "~\\.cargo\\registry", size: 5, cache: { title: "Cargo 的下载缓存", commands: ["a", "b"], text: "x" } }]), /~\\\.cargo\\registry,5,5 B,a ; b,x/);
});

test("两种语言：每一句都有英文，占位符一样，单复数对", () => {
  const web = join(import.meta.dirname, WEB, "..");
  const texts = new Set();
  for (const f of readdirSync(web, { recursive: true }).map(String)) {
    if (!f.endsWith(".js") || f.endsWith("en.js")) continue;
    const code = readFileSync(join(web, f), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*[\u4e00-\u9fff、，；][^"\n]*)"/g)) texts.add(m[1]);
  }
  assert.ok(texts.size > 200);
  const holes = (s) => [...new Set(s.match(/\{\w+\}/g))].sort().join();
  for (const x of texts) {
    assert.ok(x in en, `没有英文：${x}`);
    for (const e of [en[x]].flat()) {
      assert.equal(holes(e), holes(x), x);
      assert.doesNotMatch(e, /[\u4e00-\u9fff，。：；（）]/, x);
    }
  }
  for (const x of Object.keys(en)) assert.ok(texts.has(x), `用不到的英文：${x}`);
  setLanguage("en");
  assert.equal(t("选了 {n} 项，{size}", { n: 1, size: "2 GB" }), "1 item ticked, 2 GB");
  assert.equal(t("选了 {n} 项，{size}", { n: 1200, size: "2 GB" }), "1,200 items ticked, 2 GB");
  assert.equal(ago(Date.now() - 200 * DAY), "7 months ago");
  setLanguage("zh-CN");
  assert.equal(ago(Date.now()), "今天");
  assert.equal(ago(Date.now() - 3 * DAY - 1000), "3 天前");
  assert.deepEqual([0, 700, 1.5 * 2 ** 30, 2 ** 30, 1020 * 2 ** 20, 48.2 * 2 ** 30, 3 * 2 ** 40].map(size), ["0 B", "700 B", "1.5 GB", "1 GB", "1 GB", "48 GB", "3 TB"]);
});

test("文字：中性，不说「安全」「放心」，每一类都说全", () => {
  const web = join(import.meta.dirname, WEB);
  for (const file of readdirSync(web)) assert.doesNotMatch(readFileSync(join(web, file), "utf8").replace(/^\s*\/\/.*$/gm, ""), /安全|放心|\bsafe(ly)? to\b/i, file);
  for (const k of KINDS) for (const f of ["title", "what", "redo", "lost", "need"]) assert.ok(k[f], `${k.id} 没有 ${f}`);
  assert.equal(SMALLEST, 1 << 20);
});
