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
const start = async (o) => {
  const page = await openPage({ tools, scan, home: join(work.dir, `b${pages.length}`), ...o });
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

test("看的那个扫描关掉了，只剩另一个：重新查时看整个新的，不拿旧的文件夹去找", { skip }, async () => {
  const other = await tools.call("scan", { paths: [join(disk, "cloud")] });
  const page = await start({ look: { scan_id: other.scan_id, folder: join(disk, "cloud", "notes") }, command: "folder" });
  await page.ready();
  assert.equal(await page.eval(`document.querySelector(".top select").value`), join(disk, "cloud", "notes"));
  await tools.call("close_scan", { scan_id: other.scan_id });
  page.context.scan = { scan_id: scan.scan_id, folder: join(disk, "here"), selected: "" };
  // （现在这个扫描的文件夹 here 不含刚才的 cloud\notes，但扫描含：照样看它）
  await page.press("重新查");
  await page.ready();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`), ["notes"]);
  const here = await tools.call("scan", { paths: [join(disk, "here")] });
  page.context.scan = { scan_id: here.scan_id, folder: join(disk, "here"), selected: "" };
  await page.press("重新查");
  await page.ready();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`), ["app"]);
  await tools.call("close_scan", { scan_id: here.scan_id });
});

test("由云盘同步的：行上有标记，下面写明几项别处也会删", { skip: skip || (process.platform === "darwin" && "macOS 上造不出来") }, async () => {
  const page = await open();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project")].map((r) => r.querySelector(".name").innerText + (r.innerText.includes("由 Nextcloud 同步") ? "：同步" : "")).sort()`), ["app", "notes：同步"]);
  await tickAll(page);
  assert.match(await text(page, ".foot"), /其中 1 项由云盘同步/);
});
