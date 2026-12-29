// 一次问完（core/survey.js）和一处一处问，在真的后端上画出来一样不一样。不开窗口、不联网、不花钱；扫的是现造的文件夹。
//   node tests/plugins/ai-chat/survey-real.mjs --cli <spaceknife-cli> --work <文件夹>

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { openBackend } from "./backend.mjs";
import { randomly } from "./files.mjs";

const { values: o } = parseArgs({ options: { cli: { type: "string" }, work: { type: "string" } } });
mkdirSync(resolve(o.work), { recursive: true });
const work = mkdtempSync(join(resolve(o.work), "tmp-"));

// 三年里的几百个文件，深的、浅的、大的、零碎的
const { rand, pick } = randomly(11);
const top = join(work, "data");
const NOW = Date.now() / 1000;
for (let i = 0; i < 420; i++) {
  const dir = Array.from({ length: rand(5) }, (_, k) => `${pick(["甲", "b", "cc"])}${k}${rand(3)}`);
  const file = join(top, ...dir, `f${i}.${pick(["iso", "mp4", "txt", "js"])}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.alloc((1 + rand(i % 9 ? 60 : 700)) * 1024, 7));
  const at = NOW - rand(1200) * 86400 - 3600;
  utimesSync(file, at, at);
}

const b = await openBackend({ cli: resolve(o.cli), work, claude: "http://127.0.0.1:9/", permissions: ["scan.read"] });
let failed = 0;
try {
  const real = sk.tools;
  const { scan_id } = await b.scan(top);
  const { design } = await import("../../../plugins/spaceknife.ai-chat/web/core/design.js");
  const draw = async (panel, fast) => {
    let calls = 0;
    const tools = { list: async () => (await real.list()).filter((t) => fast || t.name !== "survey"), call: (name, a, more) => (calls++, real.call(name, a, more)) };
    globalThis.sk = { ...sk, tools };
    const from = performance.now();
    const p = (await design({ scan_id, title: "看看", panels: [panel] }, { missing: [], notes: {} })).panels[0];
    return { p, calls, ms: Math.round(performance.now() - from) };
  };
  assert.ok((await real.list()).some((t) => t.name === "survey"), "这份程序没有 survey");
  for (const panel of [
    { mark: "calendar", data: [{ from: "months" }] },
    { mark: "calendar", data: [{ from: "months", query: "*.iso;*.txt" }] },
    { mark: "area", data: [{ from: "months", step: "year" }] },
    { mark: "line", data: [{ from: "months", step: "quarter" }], running: true },
    { mark: "bars", data: [{ from: "months" }], measure: "files" },
    { mark: "flame", data: [{ from: "children" }], levels: 4 },
    { mark: "polar", data: [{ from: "children" }], levels: 3 },
  ]) {
    const [slow, fast] = [await draw(panel, false), await draw(panel, true)];
    const spot = (r) => (panel.levels ? `${r.level} ${r.path} ${r.value} ${r.from.toFixed(9)}` : `${r.name} ${r.value}`);
    const [was, is] = [slow, fast].map((x) => x.p.rows.map(spot));
    const [gone, more] = [was.filter((x) => !is.includes(x)), is.filter((x) => !was.includes(x))];
    const ok = !gone.length && (panel.levels || !more.length) && fast.calls < slow.calls;
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${JSON.stringify(panel)}：${slow.calls} 次 ${slow.ms} 毫秒 → ${fast.calls} 次 ${fast.ms} 毫秒，${is.length} 行${more.length ? `（多看到 ${more.length} 行）` : ""}${gone.length ? `，少了 ${JSON.stringify(gone.slice(0, 3))}` : ""}`);
  }
} finally {
  await b.close();
}
console.log(failed ? `${failed} 项没过` : "全部通过");
process.exit(failed ? 1 : 0);
