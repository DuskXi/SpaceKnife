// 开发者清理的短验收（short.mjs），自己起一份真的程序：
//   node tests/plugins/dev-cleanup/short-run.mjs --cli <spaceknife-cli> [--out <文件夹>]
//   node tests/plugins/dev-cleanup/short-run.mjs --shell tauri --app <程序> [--out <文件夹>]
// 哪份程序看得进页面，见 program.mjs。--out：最后的面板和主界面存成图片，没过的时候也存。

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { Report } from "../isolation/report.mjs";
import { startProgram } from "./program.mjs";
import { short } from "./short.mjs";
import { workFolder } from "./tree.mjs";

const { values: o } = parseArgs({ options: { shell: { type: "string", default: "electron" }, cli: { type: "string" }, app: { type: "string" }, out: { type: "string" } } });
const report = new Report();
const work = workFolder();
let app, ui;
try {
  app = await startProgram({ shell: o.shell, cli: o.cli, app: o.app, home: join(work.dir, "home") });
  await short({
    call: (method, params) => app.backend.call(method, params),
    main: app.main,
    panel: async (id) => (ui = await app.panel(id)),
    dir: work.dir,
    check: (ok, text) => (ok ? report.fine(text) : report.wrong(text)),
  });
} catch (e) {
  report.wrong(e.stack);
}
if (app) {
  if (o.out) {
    mkdirSync(o.out, { recursive: true });
    for (const [name, page] of [["面板", ui], ["主界面", app.main]]) await page?.shot(join(o.out, `${name}.png`)).catch((e) => console.log(`  （${name}没截到：${e.message}）`));
  }
  // 页面报的错、没载入的文件，都在插件的输出里
  const { lines } = await app.backend.call("plugin.log", { id: "lenny.dev-cleanup" }).catch(() => ({ lines: [] }));
  const errors = lines.filter((l) => l.level === "error" || l.level === "warn");
  if (errors.length) report.wrong(`插件的输出里有错：${errors.map((l) => l.text).join(" / ").slice(0, 1500)}`);
  else report.fine("插件的脚本没有报错，文件都载入了");
  await app.stop();
}
work.remove();
const { ok, text } = report.finish();
console.log(`\n${text}`);
process.exit(ok ? 0 : 1);
