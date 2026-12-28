// 大扫描里快不快：造很多项目，每个里面很多文件夹，量查找要多久、每次调用要多久。
//   node tests/plugins/dev-cleanup/many.mjs [项目数] [每个项目的文件夹数]
// 用 --release 编的 spaceknife-cli 才量得准（见 tools.mjs）。面板里另有每秒 30 次的限速（docs/plugins.md
// 第 5 节），最后一行按它估算。
// 造好的树留在 SK_TEST_WORK 里下次接着用（30 万个文件夹造一次要 40 秒），用完自己删。

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { look } from "../../../plugins/spaceknife.dev-cleanup/web/core/look.js";
import { startTools } from "./tools.mjs";
import { makeMany, WORK } from "./tree.mjs";

const [projects, folders] = [Number(process.argv[2] ?? 300), Number(process.argv[3] ?? 1000)];
const seconds = (from) => ((performance.now() - from) / 1000).toFixed(1);
const work = join(WORK, `many-${projects}x${folders}`);
const disk = join(work, "disk");
let tools;
try {
  let t = performance.now();
  if (!existsSync(join(work, "made"))) {
    makeMany(disk, projects, folders);
    writeFileSync(join(work, "made"), "");
    console.log(`造好了 ${projects} 个项目，用了 ${seconds(t)} 秒`);
  }
  tools = await startTools(join(work, "home"));
  const { scan_id } = await tools.call("scan", { paths: [disk], wait_seconds: 50 });
  const scan = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  console.log(`扫描：${scan.folders} 个文件夹，${scan.elapsed_s.toFixed(1)} 秒`);
  const took = [];
  const timed = {
    async call(name, args, options) {
      const from = performance.now();
      const r = await tools.call(name, args, options);
      took.push([performance.now() - from, name]);
      return r;
    },
  };
  t = performance.now();
  const result = await look({ tools: timed, scan });
  console.log(`列出 ${result.projects.length} 个项目：${seconds(t)} 秒，${took.length} 次调用`);
  const first = took.length;
  t = performance.now();
  await result.dates(() => {}).then(() => console.log(`日期：${seconds(t)} 秒，${took.length - first} 次调用`), (e) => console.log(`日期没有查成：${e.message}`));
  const slowest = took.sort((a, b) => b[0] - a[0]).slice(0, 3);
  console.log(`最慢的几次：${slowest.map(([ms, name]) => `${name} ${Math.round(ms)} 毫秒`).join("，")}`);
  console.log(`在面板里（每秒 30 次）大约：列出 ${(first / 30).toFixed(0)} 秒，日期另加 ${((took.length - first) / 30).toFixed(0)} 秒`);
} finally {
  await tools?.stop();
}
