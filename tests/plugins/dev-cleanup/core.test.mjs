// 「开发者清理」插件的识别：真的扫描引擎扫一棵假项目树，插件的查找流程从头跑一遍。
//   node --test tests/plugins/dev-cleanup/core.test.mjs
// 要先编出 spaceknife-cli（见 tools.mjs）。SK_TEST_WORK：假项目建在哪。

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { startTools } from "./tools.mjs";
import { cloudIn, makeTree, workFolder } from "./tree.mjs";

const WEB = "../../../plugins/spaceknife.dev-cleanup/web/core";
const { look, lastWork, RULED, SMALLEST } = await import(`${WEB}/look.js`);
const { DOUBTS, KINDS } = await import(`${WEB}/kinds.js`);
const paths = await import(`${WEB}/paths.js`);
const { choose, isIdle, byKind, NO_FILTER, DAY } = await import(`${WEB}/choose.js`);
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
  for (const no of ["资料/build", "资料/target", "code/in-place", "code/venv-in-place", "code/scripts/build", "code/stuff", "code/library", "code/small", "somewhere", "code/ue/Saved", "code/cmake-vs/out/build/x64-Debug/", "Users"]) {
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
  const heard = new Set();
  await result.dates((p) => heard.add(p));
  assert.equal(heard.size, result.projects.length);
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
  assert.equal(lastWork({ changed: undefined }), null);
});

test("由云盘同步的标出来；没有同步文件夹时只多问一次", { skip: process.platform === "darwin" && "macOS 上造不出来" }, async () => {
  const where = result.projects.map((p) => [rel(p.path), p.items[0].place]).filter(([, place]) => placeText(place));
  assert.deepEqual(where.map(([path]) => path), ["cloud/notes-app"]);
  assert.equal(placeText(where[0][1])[0], "由 Nextcloud 同步");
  tools.calls.length = 0;
  await look({ tools, scan, under: join(disk, "code") });
  assert.equal(tools.calls.filter((c) => c.name === "describe").length, 1);
  tools.calls.length = 0;
  const inside = await look({ tools, scan, under: join(disk, "cloud", "notes-app") });
  assert.equal(tools.calls.filter((c) => c.name === "describe").length, 1, "整个都在同步文件夹里，也只问一次");
  assert.deepEqual(inside.projects[0].items[0].place.sync, ["Nextcloud"]);
  assert.equal(placeText({ sync: ["a cloud service"] })[0], "由云盘程序同步");
  assert.match(placeText({ sync: [], drive: "lan" })[1], /那台服务器/);
  assert.equal(placeText({ sync: [], drive: "other" }), null, "不知道在哪的不说");
  assert.equal(placeText(null), null);
});

test("能停：停了以后不再发请求", async () => {
  const stop = new AbortController();
  let n = 0;
  const slow = { call: async (...a) => (++n === 5 && stop.abort(new Error("停")), tools.call(...a)) };
  await assert.rejects(look({ tools: slow, scan, signal: stop.signal }), /停/);
  const then = n;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(n, then);
});

// -------------------------------------------------------------------- 不用扫描的

test("规则认得的名字和内置规则一致", () => {
  const toml = readFileSync(join(import.meta.dirname, "../../../crates/sk-core/src/insights/builtin.toml"), "utf8");
  const rule = (id) => JSON.parse(toml.split("[[rule]]").find((r) => r.includes(`\nid = "${id}"`)).match(/\nnames = (\[[^\]]*\])/)[1]);
  const ruled = new Set(["node-modules", "python-venv", "pycache", "dev-tool-caches", "js-framework-build", "visual-studio-cache", "cargo-target", "build-output", "unreal-ddc"].flatMap(rule));
  for (const n of RULED) assert.ok(ruled.has(n), `内置规则里没有 ${n}`);
  for (const k of KINDS) for (const n of k.names) if (ruled.has(n)) assert.ok(RULED.includes(n), `RULED 里少了 ${n}`);
});

test("盘、用户文件夹本身不算项目；装好的程序里的不看", () => {
  for (const p of ["C:\\", "~", "C:\\Users", "C:\\Users\\lenny", "/", "/home", "/home/lenny", "/Users/lenny", "/root"]) assert.ok(paths.isTooHigh(p), p);
  for (const p of ["C:\\src", "~\\app", "~/app", "C:\\Users\\lenny\\app", "/home/lenny/app", "/srv"]) assert.ok(!paths.isTooHigh(p), p);
  for (const p of ["C:\\Program Files\\nodejs\\node_modules", "~\\AppData\\Local\\Programs\\x\\node_modules", "/usr/lib/node_modules", "/opt/x/vendor", "~\\.pyenv\\versions\\x", "/home/lenny/.oh-my-zsh/x", "/Users/lenny/Library/Application Support/x/y"]) assert.ok(paths.isInstalled(p), p);
  for (const p of ["D:\\Program Files Backup\\x", "~\\src\\app", "/home/lenny/usr/x", "/home/lenny/app/.claude/worktrees/x"]) assert.ok(!paths.isInstalled(p), p);
});

test("路径：上级、相对、写进查询", () => {
  assert.equal(paths.parentOf("C:\\a\\b"), "C:\\a");
  assert.equal(paths.parentOf("C:\\a"), "C:\\");
  assert.equal(paths.parentOf("C:\\"), null);
  assert.equal(paths.parentOf("/a"), "/");
  assert.equal(paths.parentOf("~\\a"), "~");
  assert.equal(paths.parentOf("~"), null);
  assert.equal(paths.insideOf("~\\app\\target"), "\\app\\target\\");
  assert.equal(paths.insideOf("G:\\app"), "G&#58:\\app\\");
  assert.equal(paths.insideOf("/a/b c"), "/a/b&#32:c/");
  assert.equal(paths.insideOf("~/we\\ird\n"), "/we&#92:ird&#10:/", "反斜杠在这里是名字的一部分");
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
  ];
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
