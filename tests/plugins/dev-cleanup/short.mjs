// 「开发者清理」插件的短验收，在真的程序里走最要紧的几步：装上、扫一个小的假项目文件夹、列出来、勾上、放进
// 删除篮、再取出来。给跑不了 run.mjs 的系统用（Mac）。
//
//   const { dir, remove } = workFolder();            // tree.mjs
//   await short({ call, main, panel, dir, check });  // 最后 remove()
//
// `call(方法, 参数)`：后端的协议。`main`：主界面的页面；`panel(id)`：插件的页面。两种页面只要有
// `call("Runtime.evaluate", { expression })`：program.mjs 的 Page、webkit.mjs 的 WebKit、mac.mjs 的 MacPage 都行。
// `check(对不对, 说明)`：记一条。
//
// 不看图，不用坐标：按钮都用页面自己的 click()。所以主图画不出来、窗口多大，都不影响；插件的页面被系统当成
// 看不见的时候只是慢（多等一会）。要窗口开着、没有最小化。
// 放假项目的文件夹不能在系统的临时文件夹里：规则把那里整个认成临时文件，什么都不会列。
// 什么都不删：最后核对假项目的文件一个没少。

import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sleep, until } from "./program.mjs";
import { writer } from "./tree.mjs";

const PLUGIN = join(import.meta.dirname, "../../../plugins/spaceknife.dev-cleanup");
/** 从本地装的不能用 spaceknife. 开头的 id，也不能自称 SpaceKnife：装的是改了这两处的一份。 */
const ID = "lenny.dev-cleanup";
const MB = 1 << 20;

/** 三个项目和一个不该认的文件夹：16 个文件，约 12 MB。小于 1 MB 的产物插件不列，所以不能再小多少。 */
export function smallTree(root) {
  const f = writer(root);
  f("web-app/package.json", 300, 200);
  f("web-app/package-lock.json", 900, 200);
  f("web-app/src/main.js", 2000, 200);
  f("web-app/node_modules/.package-lock.json", 400, 190);
  f("web-app/node_modules/lib/index.js", 3 * MB, 190);
  f("rust-tool/Cargo.toml", 200, 30);
  f("rust-tool/Cargo.lock", 700, 30);
  f("rust-tool/src/main.rs", 1500, 30);
  f("rust-tool/target/CACHEDIR.TAG", 177, 30);
  f("rust-tool/target/.rustc_info.json", 900, 30);
  f("rust-tool/target/debug/deps/libtool.rlib", 4 * MB, 30);
  f("py-tool/requirements.txt", 80, 3);
  f("py-tool/app.py", 1200, 3);
  f("py-tool/.venv/pyvenv.cfg", 200, 3);
  f("py-tool/.venv/lib/python3.12/site-packages/lib/data.bin", 2 * MB, 3);
  f("photos/build/a.jpg", 3 * MB, 400); // 名字像，可是不在项目里
}

/** 一个文件夹里的全部文件。 */
const filesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort().join("\n");

export async function short({ call, main, panel, dir, check }) {
  const run = async (page, expression) => {
    const r = await page.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  /** 等页面上有了能按的按钮，按下去。`find`：找到它的脚本。 */
  const press = (page, find, what) => until(() => run(page, `(() => { const b = ${find}; if (!b || b.disabled) return false; b.click(); return true; })()`), what, 60);

  // ---------------------------------------------------------------- 装上
  const files = join(dir, "plugin");
  cpSync(PLUGIN, files, { recursive: true });
  const toml = join(files, "plugin.toml");
  writeFileSync(toml, readFileSync(toml, "utf8").replace('id = "spaceknife.dev-cleanup"', `id = "${ID}"`).replace('author = "SpaceKnife"', 'author = "Lenny"'));
  const seen = await call("plugin.inspect", { path: files });
  await call("plugin.install", { preview_id: seen.preview_id, permissions: { "scan.read": true, "basket.stage": true, "files.save": true } });
  await call("settings.update", { values: { "plugins.enabled": true, "general.language": "zh-CN" } });
  check((await call("plugin.list")).plugins.some((p) => p.id === ID && p.enabled), "装上了，启用着");

  // ---------------------------------------------------------------- 扫描：在开始页写路径，按「开始扫描」
  const disk = join(dir, "disk");
  smallTree(disk);
  const before = filesIn(disk);
  await until(() => run(main, `!!document.querySelector(".path-input")`), "开始页", 60);
  await run(main, `(() => { const i = document.querySelector(".path-input"); i.value = ${JSON.stringify(disk)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await sleep(800); // （路径查过以后按钮才能按）
  await press(main, `document.querySelector(".primary.big")`, "「开始扫描」");
  const scan = await until(async () => (await call("scan.list")).scans.find((s) => s.state === "done"), "扫描完", 60);
  check(scan.files === before.split("\n").length, `扫描完了：${scan.files} 个文件`);

  // ---------------------------------------------------------------- 扫完那一条里打开插件，列出来
  await press(main, `document.querySelector(".scan-done .plugin-offer")`, "扫完那一条里插件的按钮");
  const ui = await panel(ID);
  const names = await until(async () => {
    const all = await run(ui, `[...document.querySelectorAll(".project .name")].map((e) => e.innerText).sort().join()`);
    return all.split(",").length >= 3 && all;
  }, "列出项目", 60);
  check(names === "py-tool,rust-tool,web-app", `列出三个项目，不该认的没有列：${names}`);
  const text = await run(ui, "document.body.innerText");
  check(["node_modules", "Rust 编译产物", "Python 虚拟环境"].every((x) => text.includes(x)), "写着各是什么");
  check(!(await run(ui, `!!document.querySelector(".project input:checked")`)), "默认什么都没有勾");

  // ---------------------------------------------------------------- 勾两个，放进删除篮：程序自己先问
  for (const name of ["web-app", "rust-tool"]) await press(ui, `[...document.querySelectorAll(".project")].find((e) => e.querySelector(".name").innerText === "${name}")?.querySelector("input[type=checkbox]")`, `${name} 的勾选框`);
  await until(() => run(ui, `document.querySelector(".foot").innerText.includes("选了 2 项")`), "选了 2 项");
  await press(ui, `document.querySelector("[data-key=stage]")`, "「放进删除篮」");
  const asked = await until(() => run(main, `(() => { const q = document.querySelector(".plugin-question"); return q?.querySelector(".primary:not(:disabled)") && q.innerText; })()`), "程序的询问", 30);
  check([join("web-app", "node_modules"), join("rust-tool", "target")].every((x) => asked.includes(x)), "程序自己先问，两项都写着");
  await press(main, `document.querySelector(".plugin-question .primary")`, "对话框里的「放进删除篮」");
  const basket = async () => (await call("basket.list")).items;
  const items = await until(async () => ((await basket()).length === 2 ? basket() : null), "删除篮里有 2 项", 30);
  check(items.every((i) => i.plugin === ID), "放进删除篮 2 项，标着是这个插件放的");

  // ---------------------------------------------------------------- 取出来，文件一个没少
  await press(ui, `[...document.querySelectorAll(".foot button")].find((b) => b.innerText.trim() === "全部取出")`, "「全部取出」");
  await until(async () => (await basket()).length === 0, "取出来了", 30);
  check(existsSync(disk) && filesIn(disk) === before, "取出来了；从头到尾，硬盘上一个文件没少");
}
