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
const open = async (change) => {
  const page = await openPage({ tools, scan, home: join(work.dir, `b${pages.length}`), change });
  pages.push(page);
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

test("由云盘同步的：行上有标记，下面写明几项别处也会删", { skip: skip || (process.platform === "darwin" && "macOS 上造不出来") }, async () => {
  const page = await open();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".project")].map((r) => r.querySelector(".name").innerText + (r.innerText.includes("由 Nextcloud 同步") ? "：同步" : "")).sort()`), ["app", "notes：同步"]);
  await tickAll(page);
  assert.match(await text(page, ".foot"), /其中 1 项由云盘同步/);
});
