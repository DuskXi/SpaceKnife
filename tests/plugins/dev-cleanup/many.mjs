// 大扫描里快不快、程序会不会嫌太多：量查找要多久、每次调用要多久。
//   node tests/plugins/dev-cleanup/many.mjs [项目数] [每个项目的文件夹数]      真的造一棵树再扫描
//   node tests/plugins/dev-cleanup/many.mjs --snapshot <SPACEKNIFE_HOME>    一份快照（big-snapshot 造的）
// 用 --release 编的 spaceknife-cli 才量得准（见 tools.mjs）。
// 造好的树留在 SK_TEST_WORK 里下次接着用（30 万个文件夹造一次要 40 秒），用完自己删。

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { look } from "../../../plugins/spaceknife.dev-cleanup/web/core/look.js";
import { startTools } from "./tools.mjs";
import { makeMany, WORK } from "./tree.mjs";

const seconds = (from) => ((performance.now() - from) / 1000).toFixed(1);
const wait = 50;

/** 扫描一棵造好的树，没有就先造。 */
async function tree(projects, folders) {
  const work = join(WORK, `many-${projects}x${folders}`);
  const disk = join(work, "disk");
  const t = performance.now();
  if (!existsSync(join(work, "made"))) {
    makeMany(disk, projects, folders);
    writeFileSync(join(work, "made"), "");
    console.log(`造好了 ${projects} 个项目，用了 ${seconds(t)} 秒`);
  }
  const tools = await startTools(join(work, "home"));
  return [tools, (await tools.call("scan", { paths: [disk], wait_seconds: wait })).scan_id];
}
async function snapshot(home) {
  const tools = await startTools(home);
  const { snapshots } = await tools.call("list_snapshots");
  return [tools, (await tools.call("open_snapshot", { path: snapshots[0].path })).scan_id];
}

const args = process.argv.slice(2);
const [tools, scan_id] = args[0] === "--snapshot" ? await snapshot(args[1]) : await tree(Number(args[0] ?? 300), Number(args[1] ?? 1000));
try {
  const scan = (await tools.call("list_scans")).scans.find((s) => s.scan_id === scan_id);
  console.log(`${scan.items ?? "?"} 项，${scan.folders} 个文件夹`);
  const measure = async (what, under) => {
    const took = [];
    const timed = {
      async call(name, args, options) {
        const from = performance.now();
        try {
          return await tools.call(name, args, options);
        } finally {
          took.push([performance.now() - from, name]);
        }
      },
    };
    const t = performance.now();
    const r = await look({ tools: timed, scan, under }).catch((e) => e);
    const slowest = took.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([ms, name]) => `${name} ${Math.round(ms)} 毫秒`);
    const cut = Object.entries(r.cut ?? {}).filter(([, is]) => is).map(([name]) => name);
    const found = r instanceof Error ? `没有结果：${r.message}` : `${r.projects.length} 个项目、${r.unsure.length} 个拿不准，日期不知道的 ${r.projects.filter((p) => p.blind).length}${cut.length ? `，没给全：${cut}` : ""}`;
    console.log(`${what}：${seconds(t)} 秒，${took.length} 次调用（最慢的：${slowest.join("，")}）；${found}`);
    return r;
  };
  const all = await measure("看整个扫描", null);
  // 被拒绝时，插件请用户只看一个小一点的文件夹：那样要走得通
  const { items } = await tools.call("list_children", { scan_id, path: scan.roots[0], sort: "size", limit: 1 });
  const first = all.projects?.[0]?.path ?? (await tools.call("list_children", { scan_id, path: items[0].path, sort: "size", limit: 1 })).items[0].path;
  await measure("看一个项目", first);
  await measure("看它最大的文件夹", (await tools.call("list_children", { scan_id, path: first, sort: "size", limit: 1 })).items[0].path);
} finally {
  await tools.stop();
}
