// 「开发者清理」界面上几种在真程序里不容易造出来的情形：真的页面在没有窗口的浏览器里（review-page.mjs），
// 查询走真的扫描引擎，删除篮是模拟的。
//   node --test tests/plugins/dev-cleanup/ui.test.mjs

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { findBrowser, openPage } from "./review-page.mjs";
import { startTools } from "./tools.mjs";
import { cloudIn, workFolder, writer } from "./tree.mjs";

const skip = !findBrowser() && "没有浏览器";
let work, disk, tools, scan;
const pages = [];
let opened = 0;
/** 同时最多开两个浏览器：再开就先关最早的。 */
const start = async (o) => {
  while (pages.length > 1) await pages.shift().close();
  const page = await openPage({ tools, scan, home: join(work.dir, `b${++opened}`), ...o });
  pages.push(page);
  return page;
};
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
  for (const p of pages) await p.close();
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
    await new Promise((r) => setTimeout(r, 300));
    assert.match(await text(other, ".of-room"), /占这次扫描的 [^]*这次扫描里别的/);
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

test("边找边看：先有骨架和进度，找到的能勾，停下以后都还在", { skip }, async () => {
  let halt = null; // 第二个项目的那次查询，等着
  const page = await start({ change: async (name, args, go) => {
    if (name === "list_children" && args.path.endsWith("cloud\\notes".replaceAll("\\", join("a", "b")[1]))) await new Promise((r) => (halt = r));
    return go();
  } });
  await page.until(`document.querySelectorAll(".project").length === 1`);
  assert.equal(await page.eval(`document.querySelectorAll(".rows .skeleton").length`), 2, "后面还有，用骨架说明");
  assert.match(await text(page, ".steps"), /找文件夹\s*5 \/ 5[^]*核对旁证\s*1 \/ 2/);
  await page.until(`/1 个项目\\s+1 个文件夹\\s+1\\.1 MB/.test(document.querySelector(".found").innerText)`);
  await tickAll(page);
  assert.match(await text(page, ".foot"), /选了 1 项/);
  assert.equal(await page.press("停止"), true);
  await page.until(`document.body.innerText.includes("停下来了")`);
  halt();
  await page.ready();
  assert.deepEqual(await listed(page), ["app"]);
  assert.match(await text(page, ".foot"), /选了 1 项/, "停下以后勾还在");
  assert.match(await text(page, ".list"), /没有查完：可能还有别的没有列出来/);
  assert.equal(await page.eval(`document.querySelectorAll(".skeleton").length + !document.querySelector(".steps").hidden`), 0);
  assert.deepEqual(page.errors, []);
});

test("查完时：鼠标在面板上，进度那一块留着原来的高，写着查完了；离开面板、按「收起」才收；鼠标不在就马上收", { skip }, async () => {
  const kept = `(() => { const e = document.querySelector(".steps"); return e.hidden ? "" : e.innerText; })()`;
  const top = `document.querySelector(".list").getBoundingClientRect().top`;
  for (const busy of [false, true]) {
    let hold = null;
    const page = await start({ busy, change: async (_name, args, go) => (args.sort === "modified" && (await hold), go()) });
    await page.ready();
    assert.equal(await page.eval(kept), "", "鼠标没有来过");
    const folded = await page.eval(top);
    for (const away of [`document.documentElement.dispatchEvent(new PointerEvent("pointerleave"))`, `document.querySelector(".steps [aria-label='收起']").click()`]) {
      let answer;
      hold = new Promise((r) => (answer = r));
      await page.press("重新查");
      await page.until(`/查日期\\s*0 \\/ 2/.test(document.querySelector(".steps").innerText) && document.querySelectorAll(".project").length === 2`);
      await page.eval(`void document.querySelector(".list").dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))`);
      const before = await page.eval(top);
      answer();
      await page.ready();
      assert.match(await page.eval(kept), /查日期\s*2 \/ 2[^]*2 个项目[^]*查完了，用了 \d+ 秒/);
      assert.ok(Math.abs((await page.eval(top)) - before) < 1, `列表没有动：${before} → ${await page.eval(top)}`);
      assert.ok(await page.eval(`(() => { const e = document.querySelector(".steps"); return e.scrollHeight <= e.clientHeight + 1; })()`), "写得下");
      if (away.includes("pointerleave")) {
        await page.eval(`(${away}, void document.body.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })))`);
        await new Promise((r) => setTimeout(r, 600));
        assert.notEqual(await page.eval(kept), "", "程序挪动页面时，像是离开了一下又回来，不算");
      }
      await page.eval(`void ${away}`);
      await page.until(`document.querySelector(".steps").hidden`);
      assert.ok(Math.abs((await page.eval(top)) - folded) < 1, "收回去了");
      await page.eval(`void document.documentElement.dispatchEvent(new PointerEvent("pointerleave"))`);
    }
    assert.deepEqual(page.errors, []);
  }
});

test("查得久时多出一行为什么慢：鼠标指着的那一行不动", { skip }, async () => {
  const hold = new Promise(() => {});
  const page = await start({ size: "420,460", change: async (_name, args, go) => (args.sort === "modified" && (await hold), go()) });
  // 从打开页面起，每一行的位置就占好了，不会等到写上字才长高（重新查时那几行还留着上一次的字，量不出来）
  const heights = await page.eval(`(async () => {
    const out = [];
    for (const end = performance.now() + 2000; performance.now() < end; await new Promise((r) => setTimeout(r, 10))) {
      const e = document.querySelector(".steps");
      if (e && !e.hidden && e.querySelector("ol li")) out.push(Math.round(e.getBoundingClientRect().height));
    }
    return [...new Set(out)].join();
  })()`);
  assert.match(heights, /^\d+$/, `从头到尾一样高：${heights}`);
  await page.until(`document.querySelectorAll(".project").length === 2`);
  const at = `document.querySelector(".project .head").getBoundingClientRect().top`;
  await page.eval(`void document.querySelector(".project").dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))`);
  const [before, high] = [await page.eval(at), await page.eval(`document.querySelector(".steps").offsetHeight`)];
  await page.until(`document.querySelector(".steps").innerText.includes("每秒大约问 30 次")`);
  assert.ok((await page.eval(`document.querySelector(".steps").offsetHeight`)) > high + 10, "对照：进度那一块长高了");
  assert.ok(Math.abs((await page.eval(at)) - before) < 1.5, `${before} → ${await page.eval(at)}`);
  assert.deepEqual(page.errors, []);
});

test("程序自己画进度时：告诉它在做什么、看到哪里、做了多少；按了它的「停下」就停；完了、停了都说", { skip }, async () => {
  const told = [];
  let hold = null;
  const o = { busy: true, heard: (m) => m.call?.startsWith("busy.") && told.push([m.call, m.args]), change: async (name, args, go) => {
    if (args.sort === "modified") await (hold ?? new Promise((r) => setTimeout(r, 400))); // 慢一点，报得到
    return go();
  } };
  const page = await start(o);
  await page.ready();
  assert.equal(told.at(-1)[0], "busy.done", "查完说一声");
  const sets = told.filter(([call]) => call === "busy.set").map(([, a]) => a);
  assert.ok(sets.every((a) => a.text && a.text.length <= 80 && a.stop === true && (a.total === null || a.done <= a.total)), JSON.stringify(sets));
  const dates = sets.filter((a) => /源码多久没动/.test(a.text));
  assert.ok(dates.some((a) => a.total === 2 && a.detail.startsWith(disk)), JSON.stringify(sets));
  // 自己的条子和按钮不再画
  told.length = 0;
  hold = new Promise(() => {});
  await page.press("重新查");
  await page.until(`/查日期\\s*0 \\/ 2/.test(document.querySelector(".steps").innerText)`);
  assert.equal(await page.eval(`[...document.querySelectorAll(".steps .track, .steps button")].filter((e) => e.getClientRects().length).length`), 0);
  await page.tell("stop");
  await page.until(`document.body.innerText.includes("停下来了")`);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(told.at(-1)[0], "busy.done", "停下也说一声");
  assert.deepEqual(page.errors, []);
});

test("存 CSV 时补查日期：写着补到第几个，按钮不能再按；可以不等；存的是按下时的那一栏", { skip }, async () => {
  // 产物一百多个文件都比源码新，源码的日期要另外问
  const lots = join(work.dir, "lots");
  const f = writer(lots);
  for (let i = 0; i < 12; i++) {
    f(`p${i}/package.json`, 10, 40);
    f(`p${i}/yarn.lock`, 10, 40);
    f(`p${i}/node_modules/big.js`, 1_200_000);
    for (let k = 0; k < 110; k++) f(`p${i}/node_modules/x/${k}.js`, 1);
  }
  const { scan_id } = await tools.call("scan", { paths: [lots] });
  let hold = null;
  let answer;
  const told = []; // 补查时报着「在忙」，收起来才不会慢
  const page = await start({ busy: true, heard: (m) => m.call?.startsWith("busy.") && told.push([m.call, m.args]), scan: (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id), size: "500,420", change: async (name, args, go) => {
    if (name === "find") await hold;
    if (name === "stage_for_deletion") return { added: 0, merged: 0, refused: args.paths.map((path) => ({ path, reason: "受保护的位置" })), basket: { items: [] } };
    return go();
  } });
  await page.ready();
  await new Promise((r) => setTimeout(r, 1000)); // 看得见的那几行问完
  assert.equal(told.at(-1)[0], "busy.done");
  hold = new Promise((r) => (answer = r)); // 以后问的一直没有答复
  const button = `document.querySelector('[title="把现在的列表存成 CSV"]')`;
  await page.eval(`${button}.click()`);
  await page.until(`/正在补查[^]*0 \\/ \\d+/.test(document.querySelector(".news").innerText)`);
  assert.equal(await page.eval(`${button}.disabled`), true);
  assert.deepEqual([told.at(-1)[0], told.at(-1)[1].bar, told.at(-1)[1].done], ["busy.set", false, 0]);
  // 补查时又去放进删除篮：说为什么没有放的那几句，不能被存文件的提示盖掉
  await page.eval(`document.querySelector("[data-all]:not(:disabled)").click()`);
  await page.press("放进删除篮");
  await page.until(`document.querySelector(".news").innerText.includes("受保护的位置")`);
  assert.match(await text(page, ".news"), /正在补查/, "两边都在");
  await page.press("共用缓存");
  await page.press("不等了，现在就存");
  await page.until(`document.querySelector(".news").innerText.includes("存好了")`);
  assert.match(await text(page, ".news"), /受保护的位置/);
  assert.equal(page.saved.length, 1);
  const lines = page.saved[0].text.trim().split("\r\n");
  assert.equal(lines.length, 13, "换到了别的栏，存的还是项目");
  assert.ok(lines.filter((l) => l.includes("没有查")).length > 0, "没有等到的写「没有查」");
  assert.equal(await page.eval(`${button}.disabled`), false);
  answer(); // 不等了以后才来的答复，不能又报在忙
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(told.at(-1)[0], "busy.done");
  await tools.call("close_scan", { scan_id });
  assert.deepEqual(page.errors, []);
});

test("面板收起来时接着查，查完就停；重新查时，上一次还没有答复的取消", { skip }, async () => {
  const asked = [];
  let cancelled = 0;
  let hold = new Promise(() => {}); // 第一次按日期查一直没有答复
  const page = await start({ change: async (name, args, go) => {
    asked.push(name);
    if (args.sort === "modified") await hold;
    return go();
  }, heard: (m) => m.cancel && cancelled++ });
  await page.until(`/查日期\\s*0 \\/ 2/.test(document.querySelector(".steps").innerText)`);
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
