// 「开发者清理」界面上几种在真程序里不容易造出来的情形：真的页面在没有窗口的浏览器里（review-page.mjs），
// 查询走真的扫描引擎，删除篮是模拟的。
//   node --test tests/plugins/dev-cleanup/ui.test.mjs

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test as run } from "node:test";

import { closeBrowser, closing, eventually, findBrowser, openPage } from "./review-page.mjs";
import { startTools } from "./tools.mjs";
import { cloudIn, workFolder, writer } from "./tree.mjs";

const skip = !findBrowser() && "没有浏览器";
let work, disk, tools, scan;
const test = (name, o, f) => run(name, o, closing(f));
const start = (o) => openPage({ tools, scan, home: work.dir, ...o });
const open = async (change) => {
  const page = await start({ change });
  await page.ready();
  return page;
};
const tickAll = (page) => page.eval(`document.querySelectorAll("[data-all]:not(:disabled)").forEach((b) => b.click())`);
const text = (page, where) => page.eval(`document.querySelector(${JSON.stringify(where)}).innerText`);

before(async () => {
  if (skip) return;
  work = workFolder();
  disk = join(work.dir, "disk");
  const f = writer(disk);
  for (const at of ["here/app", "cloud/notes"]) {
    f(`${at}/package.json`);
    f(`${at}/yarn.lock`);
    f(`${at}/node_modules/x/x.js`, 1_200_000);
  }
  tools = await startTools(join(work.dir, "home"), cloudIn(work.dir, join(disk, "cloud")));
  const { scan_id } = await tools.call("scan", { paths: [disk] });
  scan = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
});
after(async () => {
  await closeBrowser();
  await tools?.stop();
  work?.remove();
});

test("快照：不能放进删除篮，说明要重新扫描", { skip }, async () => {
  const page = await open(async (name, _args, go) => {
    const r = await go();
    return name === "list_scans" ? { scans: r.scans.map((s) => ({ ...s, source: "snapshot" })) } : r;
  });
  await tickAll(page);
  assert.match(await text(page, ".foot"), /选了 2 项[^]*快照，不能从这里放进删除篮/);
  assert.equal(await page.eval(`document.querySelector(".foot .primary").disabled`), true);
});

test("连着几次说「不放」，程序不再问：说清楚，勾还在", { skip }, async () => {
  const page = await open(async (name, _args, go) => {
    if (name === "stage_for_deletion") throw Object.assign(new Error("The user was NOT asked about this"), { code: "NOT_ASKED_NOW" });
    return go();
  });
  await tickAll(page);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("程序暂时不再问")`);
  assert.doesNotMatch(await text(page, ".news"), /user/);
  assert.match(await text(page, ".foot"), /选了 2 项/);
});

test("眼前没有扫描：只有一个开着就直接看它，有几个就让用户点", { skip }, async () => {
  const one = await start({ look: null, command: "whole" });
  await one.ready();
  assert.equal(await one.eval(`document.querySelectorAll(".project").length`), 2);
  assert.match(await one.eval(`document.querySelector(".top option").innerText`), /整个扫描：.*disk/, "写明看的是哪个扫描");
  const other = await tools.call("scan", { paths: [join(disk, "cloud")] });
  const page = await start({ look: null, command: "whole" });
  await page.until(`document.body.innerText.includes("看哪一个扫描")`);
  assert.equal(await page.eval(`document.querySelectorAll(".scans button").length`), 2);
  await page.press(join(disk, "cloud"));
  await page.ready();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`), ["notes"]);
  await page.press("重新查");
  await page.ready();
  assert.equal(await page.eval(`document.querySelectorAll(".project").length`), 1, "重新查的还是刚才那个扫描");
  await tools.call("close_scan", { scan_id: other.scan_id });
});

test("看的那个扫描关掉了，只剩另一个：重新查时看整个新的，不拿旧的文件夹去找；还开着就还是它", { skip }, async () => {
  const other = await tools.call("scan", { paths: [join(disk, "cloud")] });
  const page = await start({ look: { scan_id: other.scan_id, folder: join(disk, "cloud", "notes") }, command: "folder" });
  await page.ready();
  assert.equal(await page.eval(`document.querySelector(".top select").value`), join(disk, "cloud", "notes"));
  await tools.call("close_scan", { scan_id: other.scan_id });
  page.context.scan = { scan_id: scan.scan_id, folder: join(disk, "here"), selected: "" };
  await page.press("重新查");
  await page.ready();
  assert.deepEqual((await page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`)).sort(), ["app", "notes"]);
  const here = await tools.call("scan", { paths: [join(disk, "here")] });
  page.context.scan = { scan_id: here.scan_id, folder: join(disk, "here"), selected: "" };
  await page.press("重新查");
  await page.ready();
  assert.equal(await page.eval(`document.querySelectorAll(".project").length`), 2, "用户去看了别的扫描：重新查的还是列着的这个");
  assert.doesNotMatch(await page.eval(`document.querySelector(".top").innerText`), /当前文件夹/, "那个文件夹是别的扫描的");
  await tools.call("close_scan", { scan_id: here.scan_id });
});

const listed = (page) => page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`);
const ticked = (page) => page.eval(`document.querySelectorAll("input:checked").length`);

test("宽的时候：图表和详情在右边，点了只是看和筛，不替人勾", { skip }, async () => {
  const page = await start({ size: "1900,1000" });
  await page.ready();
  assert.equal(await text(page, ".detail h2"), (await listed(page))[0], "没有点过：写第一个的详情");
  assert.equal(await page.eval(`document.querySelector(".project .head").getAttribute("aria-current")`), "true");
  assert.equal(await page.eval(`document.querySelectorAll(".charts .card").length`), 5);
  assert.match(await text(page, ".of-kinds .legend"), /node_modules\s+2\.3 MB\s+100%/);
  await page.until(`document.querySelector(".detail").innerText.includes("用的是 Yarn")`);
  assert.match(await text(page, ".detail"), /源码上次改动[^]*版本库[^]*没有看到[^]*package\.json[^]*yarn\.lock[^]*看到 yarn\.lock，用的是 Yarn/);
  // 点最大的几个里的一条、点列表里的一行：换详情
  const [first, second] = await listed(page);
  await page.eval(`[...document.querySelectorAll(".bars button")].find((b) => b.innerText.startsWith(${JSON.stringify(second)})).click()`);
  assert.equal(await text(page, ".detail h2"), second);
  await page.eval(`document.querySelector(".project .head").click()`);
  assert.equal(await text(page, ".detail h2"), first);
  assert.equal(await page.eval(`document.querySelector(".project .inside").hidden`), true, "旁边有了，行里不再展开");
  // 点「1 周内」那一柱，再点一次取消；上面写着筛了什么
  await page.eval(`document.querySelector(".columns button:not(:disabled)").click()`);
  assert.match(await text(page, ".off"), /不到 1 周没动/);
  assert.equal((await listed(page)).length, 2);
  await page.eval(`document.querySelector('.columns button[aria-pressed="true"]').click()`);
  assert.equal(await page.eval(`!!document.querySelector(".off")?.innerText`), false);
  assert.equal(await ticked(page), 0, "看了半天，什么都没有勾");
  assert.match(await text(page, ".of-room"), /^列出来的占多少/);
  await page.eval(`document.querySelector(".detail [data-path]").click()`);
  assert.match(await text(page, ".of-room"), /^勾着的占多少\s+1\.1 MB/, "勾选时跟着变");
  assert.equal(await page.eval(`document.querySelectorAll(".dot.ticked").length`), 1);
  assert.match(await text(page, ".foot"), /选了 1 项/);
  assert.deepEqual(page.errors, []);
});

test("写着盘还剩多少：勾着的删掉以后约剩多少；回到窗口时再问一次；快照、问不到、根太多的不写", { skip }, async () => {
  let drive = { path: "G:\\", total: 100 * 2 ** 30, free: 40 * 2 ** 30 };
  const change = async (name, _args, go) => {
    const { drive: _, ...r } = await go();
    return name === "describe" && drive ? { ...r, drive } : r;
  };
  const page = await start({ size: "1900,1000", change });
  await page.ready();
  await page.until(`/G:\\\\ 在程序上次看时还剩 40 GB，共 100 GB/.test(document.querySelector(".of-room").innerText)`);
  assert.match(await text(page, ".of-room .legend"), /盘上别的\s+60 GB\s+60%\s+空着的\s+40 GB\s+40%/);
  await page.eval(`document.querySelector(".detail [data-path]").click()`);
  assert.match(await text(page, ".of-room"), /删掉并清空回收站以后 G:\\ 约剩 40 GB：程序上次看时还剩 40 GB[^]*移到回收站还不会空出来/);
  drive = { ...drive, free: 55 * 2 ** 30 }; // 用户去删了别的，再回来
  await page.eval(`void dispatchEvent(new Event("focus"))`);
  await page.until(`document.querySelector(".of-room").innerText.includes("上次看时还剩 55 GB")`);
  drive = { ...drive, free: null }; // 程序问不到还剩多少
  const unknown = await start({ size: "1900,1000", change });
  await unknown.ready();
  assert.match(await text(unknown, ".of-room"), /占这次扫描的 [^]*这次扫描里别的/, "不知道剩多少，不写成 0");
  // 快照也带着这个数，是拍的那时候的；根很多时，后面的可能在别的盘上
  drive = { ...drive, free: 40 * 2 ** 30 };
  const others = [];
  for (const more of [{ source: "snapshot" }, { roots: [...Array(8).fill(disk), "D:\\code"] }]) {
    const other = await start({ size: "1900,1000", change: async (name, args, go) => {
      if (args.path === "D:\\code") return { drive: { ...drive, path: "D:\\" } };
      const r = await change(name, args, go);
      return name === "list_scans" ? { scans: r.scans.map((s) => ({ ...s, ...more })) } : r;
    } });
    await other.ready();
    const said = /占这次扫描的 [^]*这次扫描里别的/;
    await eventually(async () => said.test(await text(other, ".of-room")));
    assert.match(await text(other, ".of-room"), said);
    others.push(...other.errors);
  }
  assert.deepEqual([...page.errors, ...unknown.errors, ...others], []);
});

test("窄的时候：图表收在列表上面，详情在行里展开", { skip }, async () => {
  const page = await open();
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".beside")).display`), "none");
  assert.equal(await page.eval(`document.querySelector(".fold").open`), false);
  await page.eval(`document.querySelector(".fold > summary").click()`);
  await page.eval(`document.querySelector(".fold .bars button").click()`);
  assert.equal(await page.eval(`document.querySelector(".project .head").getAttribute("aria-expanded")`), "true");
  const box = () => page.eval(`document.querySelector(".project .inside [data-path]").getBoundingClientRect().top - document.querySelector(".project .inside").getBoundingClientRect().top`);
  const before = await box();
  await page.until(`document.querySelector(".project .inside").innerText.includes("用的是 Yarn")`);
  assert.equal(await box(), before, "后到的内容不能把勾选框顶开");
  assert.deepEqual(page.errors, []);
});

test("查的时候是骨架，进度由程序画；查完一次列全；按了程序的「停下」就停，可以再查", { skip }, async () => {
  const told = [];
  let answer;
  let hold = new Promise((r) => (answer = r));
  const page = await start({ heard: (m) => m.call?.startsWith("busy.") && told.push([m.call, m.args]), change: async (name, _args, go) => (name === "survey" && (await hold), go()) });
  await page.until(`document.querySelectorAll(".rows .skeleton").length === 8`);
  assert.equal(await page.eval(`document.querySelectorAll(".project").length`), 0, "没有查完，没有什么可勾的");
  await eventually(() => told.at(-1)?.[1]?.text);
  assert.deepEqual([told.at(-1)[0], told.at(-1)[1].text, told.at(-1)[1].stop, told.at(-1)[1].bar], ["busy.set", "正在看这次扫描里有什么…", true, true]);
  answer();
  await page.ready();
  await eventually(() => told.at(-1)[0] === "busy.done");
  assert.equal(told.at(-1)[0], "busy.done", "查完说一声");
  assert.deepEqual((await listed(page)).sort(), ["app", "notes"]);
  assert.equal(await page.eval(`[...document.querySelectorAll(".skeleton")].filter((e) => e.getClientRects().length).length`), 0);
  assert.match(await text(page, ".project .when"), /今天/, "日期一起来");
  hold = new Promise(() => {});
  await page.eval(`(() => { document.querySelector(".top .icon-btn").click(); window.atOnce = [document.querySelectorAll(".project").length, document.querySelectorAll(".rows .skeleton").length, document.querySelector(".top .icon-btn").disabled].join(); })()`);
  assert.equal(await page.eval("atOnce"), "0,8,true", "点下去马上清空，不等程序答复");
  await page.tell("stop");
  await page.until(`document.querySelector(".news").innerText.includes("停下来了")`);
  await eventually(() => told.at(-1)[0] === "busy.done");
  assert.equal(told.at(-1)[0], "busy.done", "停下也说一声");
  assert.match(await text(page, ".news"), /没有查完，不等于没有东西/);
  assert.match(await text(page, ".list"), /没有查完，这里没有结果/);
  assert.equal(await page.eval(`[...document.querySelectorAll(".skeleton")].filter((e) => e.getClientRects().length).length`), 0);
  hold = null;
  await page.press("重新查");
  await page.ready();
  assert.equal((await listed(page)).length, 2);
  assert.equal(await text(page, ".news"), "");
  assert.deepEqual(page.errors, []);
});

test("程序说东西太多：说清楚不等于没有东西，点一个小一点的文件夹就能查", { skip }, async () => {
  const asked = [];
  const page = await start({ change: async (name, args, go) => {
    if (name === "survey") asked.push(args.path ?? null);
    if (name === "survey" && !args.path) throw Object.assign(new Error("too many members of made"), { code: "TOO_MANY" });
    return go();
  } });
  await page.until(`document.querySelector(".news").innerText.includes("太多")`);
  const said = await text(page, ".news");
  assert.match(said, /不等于没有东西可清理/);
  assert.doesNotMatch(said, /too many|再试一次/);
  // 提示关掉以后，列表那里也不是一片空白
  await page.until(`[...document.querySelectorAll(".news button")].some((b) => b.innerText.startsWith("here"))`);
  assert.match(await text(page, ".list"), /没有查完/);
  await page.press("here");
  await page.ready();
  assert.deepEqual(await listed(page), ["app"]);
  assert.deepEqual(asked.map((at) => at && at.slice(disk.length + 1)), [null, "here"]);
});

test("没给全：每一栏写着没有查全，没查到的不说成没有，能只看小一点的文件夹", { skip }, async () => {
  const page = await open(async (name, args, go) => {
    const r = await go();
    if (name === "survey" && !args.path) for (const of of ["made", "cache"]) r.tables[of].cut = true;
    return r;
  });
  assert.match(await text(page, ".tabs"), /项目\s*2\+/);
  assert.match(await text(page, ".list"), /没有查全[^]*没有列出来的，不等于没有/);
  assert.equal((await listed(page)).length, 2, "给了的照样列");
  // 有，只是都被筛掉了：不能说没有查到
  const least = (at) => page.eval(`(() => { const s = [...document.querySelectorAll(".side select")].at(1); s.selectedIndex = ${at}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await least(3); // 10 GB 以上
  assert.equal((await listed(page)).length, 0);
  assert.match(await text(page, ".list"), /都被筛掉了/);
  assert.doesNotMatch(await text(page, ".list"), /没有查到|没有找到/);
  await least(0);
  await page.press("共用缓存");
  assert.match(await text(page, ".list"), /没有查到，但是没有查全/);
  assert.doesNotMatch(await text(page, ".list"), /没有找到共用的缓存/);
  await page.press("项目");
  await page.eval(`document.querySelector(".narrower summary").click()`);
  await page.until(`[...document.querySelectorAll(".narrower button")].some((b) => b.innerText.startsWith("cloud"))`);
  await page.press("cloud");
  await page.ready();
  assert.deepEqual(await listed(page), ["notes"]);
  assert.doesNotMatch(await text(page, ".list"), /没有查全/);
});

test("只有日期没查全：上面说一次、给得出小一点的文件夹，每一行写着日期没有查全", { skip }, async () => {
  const page = await open(async (name, args, go) => {
    const r = await go();
    if (name === "survey" && !args.path) r.tables.linked.cut = true;
    return r;
  });
  await page.eval(`document.querySelector(".narrower summary").click()`);
  await page.until(`[...document.querySelectorAll(".list .off button")].some((b) => b.innerText.startsWith("here"))`);
  assert.match(await text(page, ".list"), /有的项目日期没有查全/);
  assert.match(await text(page, ".project .when"), /东西太多，日期没有查全/);
  assert.doesNotMatch(await text(page, ".tabs"), /\+/, "项目没有少");
});

test("查不成：说为什么，可以再试一次", { skip }, async () => {
  let fails = true;
  const page = await start({ change: async (name, _args, go) => {
    if (name === "survey" && fails) throw Object.assign(new Error("the scan is closed"), { code: "INVALID" });
    return go();
  } });
  await page.until(`document.querySelector(".news").innerText.includes("没有查完")`);
  assert.match(await text(page, ".news"), /the scan is closed/);
  assert.equal(await page.eval(`[...document.querySelectorAll(".skeleton")].filter((e) => e.getClientRects().length).length`), 0);
  fails = false;
  await page.press("再试一次");
  await page.ready();
  assert.equal((await listed(page)).length, 2);
});

test("存成 CSV：存的是现在这一栏，日期都有；「存好了」不盖掉别的提示", { skip }, async () => {
  const page = await open(async (name, args, go) => (name === "stage_for_deletion" ? { added: 0, merged: 0, refused: args.paths.map((path) => ({ path, reason: "受保护的位置" })), basket: { items: [] } } : go()));
  await tickAll(page);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("受保护的位置")`);
  await page.press("存成 CSV");
  await page.until(`document.querySelector(".news").innerText.includes("存好了")`);
  assert.match(await text(page, ".news"), /受保护的位置/);
  await page.press("共用缓存");
  await page.press("存成 CSV");
  await page.until(`!!document.querySelector(".news")`);
  await eventually(() => page.saved.length >= 2);
  const [projects, caches] = page.saved.map((x) => x.text.trim().split("\r\n"));
  assert.equal(projects.length, 3);
  const at = projects[0].split(",").indexOf("源码上次改动");
  assert.ok(projects.slice(1).every((l) => /^\d{4}-\d\d-\d\d$/.test(l.split(",")[at])), projects.join("\n"));
  assert.match(caches[0], /官方命令/);
  assert.deepEqual(page.errors, []);
});

test("面板收起来时接着查，查完就停；重新查时，上一次还没有答复的取消", { skip }, async () => {
  const asked = [];
  let cancelled = 0;
  let hold = new Promise(() => {}); // 第一次一直没有答复
  const page = await start({ change: async (name, args, go) => {
    asked.push(name);
    if (name === "survey") await hold;
    return go();
  }, heard: (m) => m.cancel && cancelled++ });
  await page.until(`document.querySelectorAll(".rows .skeleton").length === 8`);
  await page.eval(`(Object.defineProperty(document, "hidden", { configurable: true, get: () => true }), document.dispatchEvent(new Event("visibilitychange")))`);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(cancelled, 0, "收起来：正在跑的不取消");
  hold = null;
  await page.tell("command", { id: "whole" });
  await page.ready();
  assert.ok(cancelled > 0, "重新查：上一次的取消了");
  assert.match(await page.eval(`document.querySelector(".project .when").innerText`), /今天/, "收着也查完了");
  const after = asked.length;
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(asked.length, after, "查完就停下来，不再问");
  assert.deepEqual(page.errors, []);
});

test("一秒里连着点几个路径：程序一秒只定位一次，过后定位最后点的那个", { skip }, async () => {
  const shown = [];
  let at = -Infinity;
  const page = await start({ size: "1900,1000", answers: { "view.reveal": ({ path }) => {
    if (performance.now() - at < 1000) throw Object.assign(new Error("busy"), { code: "BUSY" });
    [at] = [performance.now(), shown.push(path)];
    return {};
  } } });
  await page.ready();
  const paths = await page.eval(`(() => { const all = [...document.querySelectorAll(".project .path")].slice(0, 2); const click = (i) => all[i].click(); click(0); setTimeout(() => (click(1), click(1)), 100); return all.map((e) => e.title.split("\\n")[0]).join("|"); })()`);
  await eventually(() => shown.length >= 2);
  await new Promise((r) => setTimeout(r, 1500)); // （再等等，看有没有多定位一次）
  assert.deepEqual(shown, paths.split("|"), "第二个没有丢，也没有多定位一次");
  assert.equal(await text(page, ".news"), "");
  assert.deepEqual(page.errors, []);
});

test("放进删除篮以后只重做变了的那几行：正要点的别的行不会换掉", { skip }, async () => {
  const page = await open();
  await page.eval(`(document.querySelectorAll(".head").forEach((h) => h.click()), window.kept = [...document.querySelectorAll(".project")])`);
  await page.eval(`document.querySelector(".project [data-path]").click()`);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("放进删除篮 1 项")`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project")].map((r, i) => r === kept[i])`), [false, true]);
  assert.match(await text(page, ".project"), /已经在删除篮里/);
  assert.equal(await page.eval(`document.querySelector(".project [data-path]").disabled`), true);
  await page.press("全部取出");
  await page.until(`!document.querySelector(".project [data-path]").disabled`);
  assert.equal(await page.eval(`document.querySelectorAll(".project")[1] === kept[1]`), true);
  assert.deepEqual(page.errors, []);
});

test("没放进去的：理由照程序的写；只有刚说过「不放」的才说过一会儿再按", { skip }, async () => {
  let no = false;
  const page = await open(async (name, args, go) => {
    if (name !== "stage_for_deletion") return go();
    if (no) throw Object.assign(new Error("declined"), { code: "DECLINED" });
    return { added: 0, merged: 0, refused: args.paths.map((path) => ({ path, reason: "受保护的位置" })), basket: { items: [] } };
  });
  await tickAll(page);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("受保护的位置")`);
  assert.doesNotMatch(await text(page, ".news"), /过几分钟/);
  no = true;
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("一项也没有放")`);
  no = false;
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("过几分钟可以再按")`);
});

test("由云盘同步的：行上有标记，下面写明几项别处也会删", { skip: skip || (process.platform === "darwin" && "macOS 上造不出来") }, async () => {
  const page = await open();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project")].map((r) => r.querySelector(".name").innerText + (r.innerText.includes("由 Nextcloud 同步") ? "：同步" : "")).sort()`), ["app", "notes：同步"]);
  await tickAll(page);
  assert.match(await text(page, ".foot"), /其中 1 项由云盘同步/);
});
