// 「开发者清理」插件的独立审查，界面上的（review.test.mjs 的另一半）：真的页面在没有窗口的浏览器里，
// 查询走真的扫描引擎，删除篮是模拟的（review-page.mjs），什么都不会真的删。
//   node --test tests/plugins/dev-cleanup/review-ui.test.mjs
// 没有浏览器就跳过；用哪个见 review-page.mjs。

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { asHome, findBrowser, openPage } from "./review-page.mjs";
import { findCli, startTools } from "./tools.mjs";
import { workFolder, writer } from "./tree.mjs";

const BIG = 1_200_000;
const skip = !findBrowser() && "没有浏览器";
const ODD = ["a & !b; (c) #1", "x'y%20[z]", "App", "App2", "多字节 é \u202egnp", `long${"x".repeat(150)}`];
let work, disk, tools, few, many, odd, all, busy;
const pages = [];
let opened = 0;
const start = async (o) => {
  const page = await openPage({ tools, scan: few, home: join(work.dir, `b${++opened}`), ...o });
  pages.push(page);
  return page;
};
const open = async (o) => {
  const page = await start(o);
  await page.ready();
  return page;
};
let slow; // 205 个项目的那一页
const foot = (page) => page.eval(`document.querySelector(".foot").innerText`);
/** 一个项目的那一行，展开。 */
const row = (name) => `(() => { const r = [...document.querySelectorAll(".project")].find((e) => e.querySelector(".name").innerText === ${JSON.stringify(name)}); const h = r.querySelector(".head"); if (h.getAttribute("aria-expanded") !== "true") h.click(); return r; })()`;
const later = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (skip) return;
  work = workFolder();
  disk = join(work.dir, "disk");
  const f = writer(disk);
  for (let i = 0; i < 205; i++) {
    f(`many/app${i}/Cargo.toml`, 10, 201);
    f(`many/app${i}/target/CACHEDIR.TAG`, 10, 201);
    f(`many/app${i}/target/debug/a.rlib`, BIG, 201);
  }
  for (const name of ["data", "tool"]) {
    f(`few/${name}/Cargo.toml`, 10, 201);
    f(`few/${name}/笔记.txt`, 10, 201);
    f(`few/${name}/target/CACHEDIR.TAG`, 10, 201);
    f(`few/${name}/target/debug/a.rlib`, BIG, 201);
  }
  // 名字里有查询和选择器用的字符、大小写只差一点、很长
  for (const name of ODD) {
    f(`odd/${name}/Cargo.toml`, 10, 201);
    f(`odd/${name}/target/CACHEDIR.TAG`, 10, 201);
    f(`odd/${name}/target/debug/a.rlib`, BIG + name.length * 5000, 201);
  }
  tools = await startTools(join(work.dir, "home"));
  const scan = async (folder) => {
    const { scan_id } = await tools.call("scan", { paths: [join(disk, folder)] });
    return (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  };
  for (const name of ["one", "two"]) {
    f(`home/lenny/code/${name}/Cargo.toml`, 10, 201);
    f(`home/lenny/code/${name}/target/CACHEDIR.TAG`, 10, 201);
    f(`home/lenny/code/${name}/target/debug/a.rlib`, BIG, 201);
  }
  // 产物里有一百多个文件比源码新：源码的日期要另外问
  for (let i = 0; i < 14; i++) {
    f(`busy/app${i}/package.json`, 10, 201);
    f(`busy/app${i}/yarn.lock`, 10, 201);
    f(`busy/app${i}/node_modules/big.js`, BIG, 5);
    for (let k = 0; k < 110; k++) f(`busy/app${i}/node_modules/x/${k}.js`, 1, 5);
  }
  [few, many, odd, all, busy] = [await scan("few"), await scan("many"), await scan("odd"), await scan("home"), await scan("busy")];
  // 一秒最多约 30 次调用，这一页要十几秒：先在后面载入，别的测试接着跑，最后才用它
  slow = open({ scan: many });
  slow.catch(() => {});
});
after(async () => {
  for (const p of pages) await p.close();
  await tools?.stop();
  work?.remove();
});

test("DC-12 快照里的「多久没动」，不能把拍快照以后的时间也算进去", { skip }, async () => {
  // 200 天前拍的快照，那时候每个项目都是前一天刚改过。答复里没有拍的时间，只有文件在哪
  const page = await open({ change: async (name, _args, answer) => {
    const r = await answer();
    return name === "list_scans" ? { scans: r.scans.map((s) => ({ ...s, source: "snapshot", method: "snapshot", snapshot: join(work.dir, "x.sks") })) } : r;
  } });
  const button = await page.eval(`[...document.querySelectorAll(".intro button")].map((b) => b.innerText + (b.disabled ? "（不能按）" : "")).join()`);
  assert.ok(/（0 项）|不能按/.test(button) || button === "", button);
});

test("DC-13 用户放的是一组小文件，不能说整个文件夹都在删除篮里", { skip }, async () => {
  const page = await open();
  page.basket = [{ path: join(disk, "few", "data"), kind: "group", files: 1, mine: false }];
  await page.eval(`dispatchEvent(new Event("focus"))`);
  await later(400);
  assert.equal(await page.eval(`${row("data")}.querySelector("[data-path]").disabled`), false, "target 不在那一组里，却锁着、写着已经在删除篮里");
});

test("DC-14 放进去几项，说的是实话", { skip }, async () => {
  const page = await open();
  await page.eval(`${row("tool")}.querySelector("[data-path]").click()`);
  // 勾上以后，用户在主窗口把它的上级放进了删除篮，焦点还没有回来
  page.basket = [{ path: join(disk, "few", "tool"), kind: "dir", mine: false }];
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.trim() !== ""`);
  assert.doesNotMatch(await page.eval(`document.querySelector(".news").innerText`), /放进删除篮 1 项/, "它已经在用户放的里面，这次一项也没有放");
});

test("DC-17 不担保：合计那一行不说得比知道的更满", { skip }, async () => {
  const page = await open();
  assert.match(await page.eval(`document.querySelector(".sum").innerText`), /一般|多半|通常|可能|应该/, "插件读不到文件内容，只凭名字和位置认");
});

test("换排序、换筛选、重画以后，放进去的就是勾着的那几项；取出的也是", { skip }, async () => {
  const page = await open({ scan: odd });
  const pickUp = (label, value) => page.eval(`(() => { const s = [...document.querySelectorAll(".pick")].find((e) => e.firstChild.textContent === ${JSON.stringify(label)}).querySelector("select"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  assert.equal(await page.eval(`document.querySelectorAll(".project").length`), ODD.length);
  const wanted = ODD.filter((_, i) => i !== 3).map((n) => join(disk, "odd", n, "target")).sort();
  // 前一半先勾，换了排序和筛选再勾后一半
  const tick = (path) => page.eval(`(() => { document.querySelectorAll('.head[aria-expanded="false"]').forEach((h) => h.click()); const b = [...document.querySelectorAll("[data-path]")].find((e) => e.dataset.path === ${JSON.stringify(path)}); b.click(); return b.checked; })()`);
  for (const path of wanted.slice(0, 3)) assert.equal(await tick(path), true, path);
  await pickUp("排序", "name");
  await pickUp("没动多久", "180");
  for (const path of wanted.slice(3)) assert.equal(await tick(path), true, path);
  await pickUp("排序", "idle");
  await pickUp("没动多久", "0");
  const ticked = await page.eval(`[...document.querySelectorAll("[data-path]")].filter((e) => e.checked).map((e) => e.dataset.path).sort()`);
  assert.deepEqual(ticked, wanted);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("放进删除篮 5 项")`);
  assert.deepEqual(page.basket.map((b) => b.path).sort(), wanted);
  page.basket.push({ path: join(disk, "odd", "App2", "target"), kind: "dir", mine: false });
  await page.press("全部取出");
  await page.until(`document.querySelector(".news").innerText.includes("取出了 5 项")`);
  assert.deepEqual(page.basket.map((b) => b.path), [join(disk, "odd", "App2", "target")], "用户自己放的还在");
});

/** 程序先问用户（docs/plugins.md 第 5.4 节）：`answer(paths)` 替用户答。 */
const asks = (answer) => ({ change: async (name, args, go) => {
  if (name !== "stage_for_deletion") return go();
  const no = await answer(args.paths);
  if (no) return no;
  return go();
} });
const declined = () => { throw Object.assign(new Error("The user was asked and does not want these in the Delete basket."), { code: "DECLINED" }); };
const news = (page) => page.eval(`document.querySelector(".news").innerText`);
const ticked = (page) => page.eval(`[...document.querySelectorAll("[data-path]")].filter((e) => e.checked).length`);

test("程序问的时候等着；答「不放」，一项没放，勾着的还在，可以再按", { skip }, async () => {
  let say;
  const page = await open(asks(() => new Promise((yes, no) => { say = { yes, no: () => { try { declined(); } catch (e) { no(e); } } }; })));
  await page.eval(`${row("tool")}.querySelector("[data-path]").click()`);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".foot").innerText.includes("等你回答")`);
  assert.equal(await page.press("等你回答"), false, "等的时候不能再按");
  say.no();
  await page.until(`document.querySelector(".news").innerText.includes("一项也没有放")`);
  assert.equal(page.basket.length, 0);
  assert.equal(await ticked(page), 1);
  // 等的途中重新查了一遍：答了以后照样说得对，不出错
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".foot").innerText.includes("等你回答")`);
  await page.press("重新查");
  await page.ready();
  say.yes();
  await page.until(`document.querySelector(".news").innerText.includes("放进删除篮 1 项")`);
  assert.equal(page.basket.length, 1);
});

test("DC-29 刚说过「不放」又按一次：程序不再问，要说清为什么、怎么办，勾着的留着", { skip }, async () => {
  let n = 0;
  const page = await open(asks((paths) => {
    if (++n === 1) declined();
    // crates/sk-server/src/plugins/stage.rs：5 分钟内再要同样的，不问就拒绝
    return { added: 0, merged: 0, already_covered: 0, refused: paths.map((path) => ({ path, reason: "用户刚才两次没有同意放它" })), basket: { items: [] } };
  }));
  await page.eval(`${row("tool")}.querySelector("[data-path]").click()`);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("一项也没有放")`);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("没有放进去")`);
  const said = await news(page);
  assert.match(said, /过几分钟可以再按[^]*用户刚才两次没有同意放它/, `没有说怎么办：${said}`);
  assert.equal(await ticked(page), 1, "没有放进去，勾却没有了");
});

test("DC-32 没有查成在不在云盘、网络盘上，要说出来，不能和「只在这台电脑上」一个样子", { skip: "0.4.0 起：在哪和产物在同一行里一起交回，没有「单独没有查成」这回事了" }, async () => {
  const page = await open({ change: async (name, _args, go) => {
    if (name === "describe") throw new Error("not in the scan");
    return go();
  } });
  assert.match(await page.eval(`document.body.innerText`), /云盘|网络盘/, "只写着「有 1 处没有看成（可能刚被删掉）」，看不出是哪件事");
});

const names = (page) => page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText).sort()`);

test("入口：选中了一个文件夹，只看它；从命令面板看当前文件夹也是", { skip }, async () => {
  const one = await open({ look: { selected: join(disk, "few", "data") }, command: "selected" });
  assert.deepEqual(await names(one), ["data"]);
  const file = await open({ look: { selected: join(disk, "few", "data", "笔记.txt") }, command: "selected" });
  assert.deepEqual(await names(file), ["data"], "选中的是文件：看它所在的文件夹");
  const here = await open({ look: { folder: join(disk, "few", "tool") }, command: "folder" });
  assert.deepEqual(await names(here), ["tool"]);
});

test("DC-33 详情栏没有选中东西时显示的是当前文件夹：「在这里找」找的也要是它", { skip }, async () => {
  // apps/desktop/app/components/shell/Inspector.vue：the selection, or the zoom root when nothing is selected
  const page = await open({ look: { folder: join(disk, "few", "data"), selected: "" }, command: "selected" });
  assert.deepEqual(await names(page), ["data"], "找了整个扫描");
});

test("DC-37 用户文件夹换成 ~ 时（默认就是），只看一个文件夹还是只看它", { skip }, async () => {
  // 扫描的是整个 home（好比 C:\\），用户文件夹是里面的 lenny：根照原样写，文件夹写成 ~\\code\\one
  const { hide, show } = asHome(join(disk, "home", "lenny"));
  const change = async (name, args, go) => hide(name === "deletion_basket" ? await go() : await tools.call(name, show(args)));
  for (const [command, look] of [["selected", { selected: join(disk, "home", "lenny", "code", "one") }], ["selected", { folder: join(disk, "home", "lenny", "code", "one") }], ["folder", { folder: join(disk, "home", "lenny", "code", "one") }]]) {
    const page = await open({ scan: all, change, command, look: hide(look) });
    assert.deepEqual(await names(page), ["one"], `${command} ${JSON.stringify(look)}：找了整个扫描`);
  }
});

test("DC-44 范围是用户文件夹外面的一层（在盘的最上层按「看当前文件夹」），照样查得完", { skip }, async () => {
  const { hide, show } = asHome(join(disk, "home", "lenny"));
  const change = async (name, args, go) => hide(name === "deletion_basket" ? await go() : await tools.call(name, show(args)));
  for (const folder of [all.roots[0], join(disk, "home")]) {
    const page = await open({ scan: all, change, command: "folder", look: hide({ folder }) });
    assert.deepEqual(await names(page), ["one", "two"], await page.eval(`document.querySelector(".news").innerText`));
  }
});

test("DC-45 导出的清单：没有滚到过的行，源码上次改动也要有", { skip }, async () => {
  const page = await open({ scan: busy, size: "500,420" });
  await later(1500); // 看得到的那几行都问完
  await page.eval(`document.querySelector('[title="把现在的列表存成 CSV"]').click()`);
  for (let i = 0; i < 300 && !page.saved.length; i++) await later(100);
  const [head, ...lines] = page.saved[0].text.trim().split("\r\n").map((l) => l.split(","));
  const at = head.findIndex((x) => x.includes("源码上次改动"));
  assert.equal(lines.length, 14);
  assert.equal(lines.filter((l) => !l[at]).length, 0, `${lines.filter((l) => !l[at]).length} 行是空的，看着像查不出来`);
});

test("DC-46 窄的页面：展开得快，后来问到的源码日期也要写进详情", { skip }, async () => {
  // 源码的日期答得慢一点
  const page = await open({ scan: busy, size: "500,900", change: async (name, args, go) => (name === "find" && args.sort === "modified" && /big|node_modules/.test(args.query) && (await later(1500)), go()) });
  await page.eval(`(() => { const r = document.querySelector(".project"); r.querySelector(".head").click(); })()`);
  await page.until(`document.querySelector(".project .parts li")`);
  await page.until(`!document.querySelector(".project .when").innerText.includes("正在看")`);
  await later(300);
  assert.match(await page.eval(`document.querySelector(".project dl.about").innerText`), /源码上次改动/, "行上有了日期，展开的详情里没有");
});

test("DC-47 程序自己画进度：告诉它做到哪里，不能把查找的名额占掉一大半", { skip }, async () => {
  const calls = [];
  await open({ scan: busy, busy: true, heard: (m) => m.call && calls.push(m.call) });
  const [told, asked] = ["busy.set", "tools.call"].map((n) => calls.filter((c) => c === n).length);
  // （每秒约 30 条是一起算的；画面一秒最多换 10 次，多的都白发）
  assert.ok(told <= asked / 2, `查了 ${asked} 次，进度发了 ${told} 次`);
});

test("DC-48 宽的页面：删除篮里拿出一项、又放进一项，回来时详情也要跟着变", { skip }, async () => {
  const page = await open({ scan: few, size: "1500,1000" });
  const target = (name) => ({ path: join(disk, "few", name, "target"), kind: "dir", mine: false });
  const inDetail = `document.querySelector(".detail").innerText.includes("已经在删除篮里")`;
  const shown = await page.eval(`document.querySelector(".detail h2").innerText`);
  const other = shown === "data" ? "tool" : "data";
  const back = async (name) => {
    page.basket = [target(name)];
    await page.eval(`void dispatchEvent(new Event("focus"))`);
    await later(500);
  };
  await back(other);
  assert.equal(await page.eval(inDetail), false, "对照：放进去的是另一个项目");
  await back(shown);
  assert.equal(await page.eval(inDetail), true, "个数没变，详情里写的还是原来的");
});

test("DC-49 补查源码日期时又按了一次「存成 CSV」：只存一份，内容不重复", { skip: "0.4.0 起：日期一次给全，存 CSV 前不用补查" }, async () => {
  let slow = false; // 项目多的时候要补查很久
  const page = await open({ scan: busy, size: "500,420", change: async (name, _args, go) => (slow && name === "find" && (await later(400)), go()) });
  slow = true;
  const save = `document.querySelector('[title="把现在的列表存成 CSV"]').click()`;
  await page.eval(save);
  await later(200);
  assert.match(await page.eval(`document.querySelector(".news").innerText`), /正在补查/, "对照：还在补查");
  await page.eval(save);
  for (let i = 0; i < 300 && !page.saved.length; i++) await later(100);
  await later(1000);
  assert.deepEqual(page.saved.map((s) => s.text.trim().split("\r\n").length), [15], "每一份有几行（1 行表头、14 个项目）");
});

test("DC-51 面板变窄、变宽以后，键盘还停在原来那个项目上", { skip }, async () => {
  const page = await open({ scan: few, size: "1500,1000" });
  const at = `document.activeElement.closest(".project")?.querySelector(".name").innerText ?? document.activeElement.tagName`;
  await page.eval(`document.querySelector(".project .head").focus()`);
  const name = await page.eval(at);
  for (const width of [1000, 500, 1000]) {
    await page.resize(width, 900);
    await later(400);
    assert.equal(await page.eval(at), name, `宽 ${width}`);
  }
});

test("DC-52 补查到第几个：数字一直在变，读屏软件不能每变一次就把整条提示念一遍", { skip: "0.4.0 起：不用补查了，没有一直在变的数字" }, async () => {
  let slow = false;
  const page = await open({ scan: busy, size: "500,420", change: async (name, _args, go) => (slow && name === "find" && (await later(400)), go()) });
  slow = true;
  await page.eval(`document.querySelector('[title="把现在的列表存成 CSV"]').click()`);
  const number = `[...document.querySelectorAll(".news p")].find((e) => /^\\d+ \\/ \\d+$/.test(e.innerText.trim()))`;
  await page.until(`!!${number}`, 5);
  // 最近的一层说了算：role=alert、status 会念，aria-live="off" 不念
  const heard = await page.eval(`(() => { const e = ${number}.closest("[aria-live], [role=alert], [role=status]"); return !!e && e.getAttribute("aria-live") !== "off"; })()`);
  for (let i = 0; i < 300 && !page.saved.length; i++) await later(100);
  assert.equal(page.saved.length, 1, "对照：查完就存了");
  assert.equal(heard, false, "数字在会念出来的提示里");
});

test("DC-53 勾着的删掉以后约剩多少：程序默认移到回收站，要清空才空出来，得说清楚", { skip }, async () => {
  const change = async (name, _args, go) => (name === "describe" ? { ...(await go()), drive: { path: "G:\\", total: 100 * 2 ** 30, free: 40 * 2 ** 30 } } : go());
  const page = await open({ scan: few, size: "1900,1000", change });
  await page.until(`document.querySelector(".of-room").innerText.includes("还剩 40 GB")`);
  await page.eval(`document.querySelector(".detail [data-path]").click()`);
  const said = await page.eval(`document.querySelector(".of-room").innerText`);
  assert.match(said, /约剩/, "对照：写了删掉以后约剩多少");
  assert.match(said, /回收站/, said);
});

test("DC-54 一次扫了 8 个以上的地方，后面的在另一块盘上：不能当成都在一块盘上", { skip }, async () => {
  const more = Array.from({ length: 8 }, (_, i) => `${i < 7 ? "G" : "D"}:\\lenny\\more${i}`);
  const drive = (path) => ({ path: `${path[0]}:\\`, total: 100 * 2 ** 30, free: 40 * 2 ** 30 });
  const page = await open({ scan: { ...few, roots: [...few.roots, ...more] }, size: "1900,1000", change: async (name, args, go) => {
    if (name === "list_scans") return { scans: (await go()).scans.map((s) => (s.scan_id === few.scan_id ? { ...s, roots: [...few.roots, ...more] } : s)) };
    if (name === "describe" && more.includes(args.path)) return { path: args.path, kind: "dir", drive: drive(args.path) };
    if (name === "describe" && args.path === few.roots[0]) return { ...(await go()), drive: drive("G:") };
    return go();
  } });
  await later(1000);
  assert.doesNotMatch(await page.eval(`document.querySelector(".of-room").innerText`), /还剩/, "第 9 个在 D 盘");
});

test("DC-55 真的快照：里面存着拍的那时候盘还剩多少，不能写成「程序上次看时还剩」", { skip }, async () => {
  // 命令行扫描会自动存一份快照，放在同一个数据文件夹里
  execFileSync(findCli(), ["scan", join(disk, "few")], { env: { ...process.env, SPACEKNIFE_HOME: join(work.dir, "home") }, stdio: "ignore" });
  const { snapshots } = await tools.call("list_snapshots");
  const { scan_id } = await tools.call("open_snapshot", { path: snapshots.find((s) => s.roots[0] === join(disk, "few")).path });
  const old = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  assert.equal(old.source, "snapshot");
  const page = await open({ scan: old, size: "1900,1000" });
  await later(1000);
  const said = await page.eval(`document.querySelector(".of-room").innerText`);
  await tools.call("close_scan", { scan_id });
  assert.doesNotMatch(said, /还剩/, said);
});

test("DC-56 还在查日期就存 CSV：补查先完，程序的进度条和「停下」还要在", { skip: "0.4.0 起：没有查完就没有列表，存不了" }, async () => {
  const told = [];
  let answer;
  const held = new Promise((r) => (answer = r)); // 有一个项目的日期一直没有答复（同时最多问两个，只能压住一个）
  const isDate = (args) => args.sort === "modified" && !/big|node_modules/.test(args.query);
  const page = await start({ scan: busy, busy: true, size: "500,420", heard: (m) => m.call?.startsWith("busy.") && told.push([m.call, m.args]), change: async (name, args, go) => {
    if (name === "find" && isDate(args) && /app7$/.test(args.path ?? "")) await held;
    return go();
  } });
  await page.until(`/查日期\\s*13 \\/ 14/.test(document.querySelector(".steps").innerText)`, 40);
  await later(1500); // 看得见的那几行问完
  assert.equal(told.at(-1)[1]?.stop, true, "对照：还在查，程序那边有「停下」");
  await page.eval(`document.querySelector('[title="把现在的列表存成 CSV"]').click()`);
  for (let i = 0; i < 200 && !page.saved.length; i++) await later(100);
  assert.equal(page.saved.length, 1, "对照：存好了");
  await later(500);
  const last = told.at(-1);
  answer();
  await page.ready();
  assert.deepEqual([last[0], last[1]?.stop, last[1]?.bar], ["busy.set", true, true], "还在查，却说忙完了");
});

test("DC-57 报进度占查询的名额：一秒最多报四五次", { skip: "0.4.0 起：整个扫描只问一次，只报一次在忙" }, async () => {
  // （v1.js 每发一条都扣一个名额，每秒只补 30 个。按时间算，不按占查询的几分之几：机器慢的时候查得少，报得不少。
  // 以后程序不让进度占名额了，这条就可以去掉）
  let [asked, told] = [0, 0];
  await start({ scan: many, busy: true, heard: (m) => (m.call === "tools.call" && asked++, m.call === "busy.set" && told++) });
  for (let i = 0; i < 600 && asked < 70; i++) await later(50); // 头几秒搜整个扫描，没有什么可报；然后一个一个核对
  told = 0;
  await later(5000);
  assert.ok(told > 5, `对照：一直在报，${told} 次`);
  assert.ok(told <= 30, `5 秒里报了 ${told} 次`);
});

test("DC-59 查完的那一刻：鼠标正停在一个项目上，底下不能换成别的项目", { skip: "0.4.0 起：没有查完就没有列表，底下没有东西可换" }, async () => {
  for (const program of [false, true]) {
    let answer;
    const held = new Promise((r) => (answer = r)); // 有一个项目的日期一直没有答复，别的都列出来了
    const page = await start({ scan: busy, busy: program, size: "500,900", change: async (name, args, go) => {
      if (name === "find" && args.sort === "modified" && !/big|node_modules/.test(args.query) && /app7$/.test(args.path ?? "")) await held;
      return go();
    } });
    await page.until(`/查日期\\s*13 \\/ 14/.test(document.querySelector(".steps").innerText)`, 40);
    await later(1000);
    // 第三个项目的勾选框，鼠标刚移过来
    const at = JSON.parse(await page.eval(`(() => { const r = document.querySelectorAll(".project [data-all]")[2].getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2]); })()`));
    const under = `document.elementFromPoint(${at.join(",")})?.closest(".project")?.querySelector(".name").innerText ?? "别的东西"`;
    const before = await page.eval(`(document.elementFromPoint(${at.join(",")}).dispatchEvent(new PointerEvent("pointermove", { bubbles: true })), ${under})`);
    answer();
    await page.until(`!document.querySelector(".status").textContent`);
    assert.equal(await page.eval(under), before, program ? "程序画进度" : "自己画进度");
  }
});

test("DC-60 查的时候改了排序：查完那一刻重排，鼠标底下不能换成别的项目", { skip }, async () => {
  // 越大的越新：按大小排和按多久没动排，正好相反
  const at = join(work.dir, "sorted");
  const f = writer(at);
  for (let i = 0; i < 12; i++) {
    f(`s${i}/Cargo.toml`, 10, 300 - i * 20);
    f(`s${i}/target/CACHEDIR.TAG`, 10, 300 - i * 20);
    f(`s${i}/target/debug/a.rlib`, BIG + i * 50_000, 300 - i * 20);
  }
  const { scan_id } = await tools.call("scan", { paths: [at] });
  let answer;
  const held = new Promise((r) => (answer = r)); // 日期都还没有答复
  const page = await start({ scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id), size: "500,900", change: async (_name, args, go) => (args.sort === "modified" && (await held), go()) });
  await page.until(`document.querySelectorAll(".project").length === 12`, 40);
  await page.eval(`(() => { const s = [...document.querySelectorAll(".side select")].find((e) => [...e.options].some((o) => o.text.includes("最久没动"))); s.selectedIndex = [...s.options].findIndex((o) => o.text.includes("最久没动")); s.dispatchEvent(new Event("change", { bubbles: true })); s.blur(); })()`);
  await later(300);
  const [x, y] = JSON.parse(await page.eval(`(() => { const r = document.querySelectorAll(".project [data-all]")[2].getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2]); })()`));
  const under = `document.elementFromPoint(${x}, ${y})?.closest(".project")?.querySelector(".name").innerText ?? "别的东西"`;
  const before = await page.eval(`(document.elementFromPoint(${x}, ${y}).dispatchEvent(new PointerEvent("pointermove", { bubbles: true })), ${under})`);
  answer();
  await page.ready();
  await later(1500); // 鼠标停着不动，正要点
  assert.equal(await page.eval(under), before);
});

test("DC-38 换到别的扫描以后，「整个扫描：甲」看的还是甲", { skip }, async () => {
  const page = await open({ scan: few });
  // 用户去看另一个扫描的标签，再回来：列表还是之前那个，下拉框里也写着它的名字
  page.context = { ...page.context, scan: { scan_id: all.scan_id, folder: all.roots[0], selected: "" } };
  await page.tell("context", page.context);
  await page.until(`document.querySelector(".news").innerText.includes("现在打开的是另一个扫描")`);
  const label = await page.eval(`document.querySelector(".top select").options[0].innerText`);
  assert.ok(label.includes("few"), label);
  await page.eval(`(() => { const s = document.querySelector(".top select"); s.selectedIndex = 0; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await later(300);
  await page.ready();
  assert.deepEqual(await names(page), ["data", "tool"], `选的是「${label}」`);
});

test("DC-41 快照：图表也不能按多久没动来挑（DC-12）", { skip }, async () => {
  const page = await open({ size: "1500,1000", change: async (name, _args, go) => {
    const r = await go();
    return name === "list_scans" ? { scans: r.scans.map((s) => ({ ...s, source: "snapshot", method: "snapshot" })) } : r;
  } });
  const offered = await page.eval(`[...document.querySelectorAll('[data-key^="age/"], .plot .area')].filter((e) => e.getClientRects().length && !e.disabled).length`);
  assert.equal(offered, 0, "快照拍了多久不知道，图上却照现在的时间算，点一段就筛出来");
});

test("边找边勾：后来又找到的不会跟着勾上，放进去的就是勾着的", { skip: "0.4.0 起：查完一次列全，不会后来又找到" }, async () => {
  // 有一个项目列得慢，别的先出来
  const page = await start({ scan: odd, change: async (name, args, go) => (name === "list_children" && (await later(args.path.includes("longx") ? 1500 : 50)), go()) });
  await page.until(`document.querySelectorAll(".project").length >= 1`);
  const before = await page.eval(`document.querySelectorAll(".project").length`);
  await page.eval(`document.querySelectorAll("[data-all]:not(:disabled)").forEach((b) => b.checked || b.click())`);
  const said = Number(/选了 (\d+) 项/.exec(await foot(page))[1]);
  await page.ready();
  assert.ok(before < ODD.length, `勾的时候已经全出来了：${before}`);
  assert.equal(Number(/选了 (\d+) 项/.exec(await foot(page))[1]), said);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("放进删除篮 ${said} 项")`);
  assert.equal(page.basket.length, said);
});

test("宽的页面：在详情里勾，点图表只筛不勾，放进去的就是勾着的", { skip }, async () => {
  const page = await open({ scan: few, size: "1500,1000" });
  await page.eval(`[...document.querySelectorAll(".project")].find((e) => e.querySelector(".name").innerText === "tool").querySelector(".head").click()`);
  await page.until(`document.querySelector(".detail h2")?.innerText === "tool"`);
  await page.eval(`document.querySelector(".detail [data-path]").click()`);
  assert.match(await foot(page), /选了 1 项/);
  for (const what of [`[data-key^="kind/"]`, `[data-key^="age/"]:not(:disabled)`, `[data-key^="top/"]`]) await page.eval(`document.querySelector('${what}').click()`);
  assert.match(await foot(page), /选了 1 项/, "点图表以后勾的数变了");
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("放进删除篮 1 项")`);
  assert.deepEqual(page.basket.map((b) => b.path), [join(disk, "few", "tool", "target")]);
});

test("DC-43 窄的页面：刚点开的说明，不会过一会儿自己合上", { skip }, async () => {
  let slow = false; // 展开以后才问的那几样答得慢一点
  const page = await open({ size: "500,900", change: async (_name, _args, go) => (slow && (await later(400)), go()) });
  slow = true;
  await page.eval(`(${row("tool")}, document.querySelector(".project details.facts summary").click())`);
  await later(100);
  assert.equal(await page.eval(`document.querySelector(".project details.facts").open`), true, "对照：点开了");
  await page.until(`document.querySelector(".project .parts")`); // 问到的都写上了
  await later(300);
  assert.equal(await page.eval(`document.querySelector(".project details.facts").open`), true, "答复来了以后重画了一遍，用户点开的又合上了");
});

test("DC-34 在开始页点它的卡片，别的标签里有扫描时，不能说还没有打开的扫描", { skip }, async () => {
  const page = await start({ look: null, command: "whole" });
  await page.until(`document.querySelector(".top .icon-btn")?.disabled === false`);
  assert.doesNotMatch(await page.eval(`document.body.innerText`), /还没有打开的扫描/, "打开着 3 个，只是眼前不是");
});

test("DC-35 选中的东西刚刚没了：要说一声，不能一片空白", { skip }, async () => {
  const page = await start({ look: { selected: join(disk, "few", "没有了") }, command: "selected" });
  await later(2500);
  assert.notEqual((await page.eval(`document.querySelector(".news").innerText + document.querySelector(".list").innerText`)).trim(), "");
});

test("DC-11 快捷按钮勾上了列表里还没画出来的，要写明有多少看不见；DC-20 超过 200 项时有办法先放一部分", { skip }, async (t) => {
  const page = await slow;
  const drawn = await page.eval(`document.querySelectorAll(".project").length`);
  assert.equal(await page.press("选中半年没动的"), true);
  const said = await foot(page);
  const n = Number(/选了 (\d+) 项/.exec(said)[1]);
  await t.test("DC-11", () => assert.ok(n <= drawn || /看不见|没有显示|还没显示/.test(said), `勾了 ${n} 项，画出来 ${drawn} 个，下面没有说：${said}`));
  await t.test("DC-20", async () => assert.ok(await page.eval(`[...document.querySelectorAll(".foot button.primary")].some((b) => !b.disabled)`), said));
});

test("页面自己没有出过错", { skip }, () => {
  assert.deepEqual(pages.flatMap((p) => p.errors), []);
});
