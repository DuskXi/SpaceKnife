// 用真的 Claude 看图画得合不合适：三份混杂的盘（mixed.mjs，全是造的），各问一次「分析一下」再追问两三句，整段对话
// 存下来，用 look.mjs 截图，由人来看：每张图说的是不是一件值得说的事，换一种形式会不会更清楚。这里只打印用了什么、
// 哪些没成，不打分。要花钱，不进 CI，没给密钥就跳过；不开窗口，不扫描任何真的文件夹。
//   node tests/plugins/ai-chat/real-mixed.mjs --cli <spaceknife-cli> --work <文件夹> --env <有密钥的文件>
//        [--budget 5] [--model haiku] [--only 系统盘,…] [--turns 9] [--tag 名字]
//   TALKS=<文件夹>/results/<名字>/对话.json node tests/plugins/ai-chat/look.mjs --out … --only 对话

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { openBackend } from "./backend.mjs";
import { keyFrom, startGateway } from "./gateway.mjs";
import { MIXED, TALKS } from "./mixed.mjs";
import { surveying } from "./survey.mjs";

const { values: o } = parseArgs({ options: { cli: { type: "string" }, work: { type: "string" }, env: { type: "string" }, budget: { type: "string", default: "5" }, model: { type: "string", default: "haiku" }, only: { type: "string" }, turns: { type: "string", default: "9" }, tag: { type: "string", default: "mixed" } } });
if (!o.env) {
  console.log("没有给 --env（有 ANTHROPIC_API_KEY 的文件）：跳过");
  process.exit(0);
}
const base = resolve(o.work);
mkdirSync(base, { recursive: true });
const work = mkdtempSync(join(base, "tmp-"));
const secret = keyFrom(o.env);
const gateway = await startGateway({ key: () => secret, budget: Number(o.budget), ledger: join(base, "ledger.json") });
const core = (f) => import(new URL(`../../../plugins/spaceknife.ai-chat/web/core/${f}`, import.meta.url));
const out = {};
let b = null;
try {
  const models = (await (await fetch(`${gateway.url}/v1/models?limit=1000`, { headers: { "anthropic-version": "2026-10-21" } })).json()).data;
  const model = models?.find((m) => m.id.includes(o.model))?.id;
  if (!model) throw new Error(`列表里没有 ${o.model}`);
  b = await openBackend({ cli: resolve(o.cli), work, claude: `${gateway.url}/`, permissions: ["scan.read", "snapshots.read", "net"] });
  const { config } = await core("config.js");
  await config.load();
  await config.set({ service: "claude", models: { claude: model } });
  await config.setOptions({ service: "claude", model }, { most: 16_000 });
  const real = globalThis.sk;
  const list = await real.tools.list();
  const { run } = await core("agent.js");
  const { userMessage, textOf } = await core("messages.js");
  console.log(`模型：${model}；已经花了 $${gateway.spent.toFixed(3)}，上限 $${o.budget}`);
  for (const [name, plain] of Object.entries(MIXED)) {
    const d = surveying(plain); // （插件自己会用 survey 一次问完，和真的程序一样）
    if (o.only && !o.only.split(",").includes(name)) continue;
    const drives = { name: "list_drives", description: "The drives of this computer: size, used and free space.", input_schema: { type: "object", properties: {} } };
    globalThis.sk = {
      ...real,
      // 插件连的是本机的转发口；算钱要看主机名，这里说出真正去的地方
      endpoints: { ...real.endpoints, get: async (id) => (id === "claude" ? { host: "api.anthropic.com", reach: "public" } : real.endpoints.get(id)) },
      tools: { list: async () => [...list.filter((t) => t.name in d.tools && t.name !== "list_drives"), drives], call: async (t, a) => structuredClone(d.tools[t].run(a)) },
    };
    const chat = { id: name, title: name, summary: null, messages: [] };
    out[name] = chat.messages;
    const before = gateway.here();
    for (const question of TALKS[name].slice(0, Number(o.turns))) {
      const from = chat.messages.length;
      chat.messages.push(userMessage(question, { scan_id: "scan-now", folder: d.HOME, selected: "", filter: "" }));
      await run(chat, { changed() {} });
      const now = chat.messages.slice(from);
      const charts = now.map((m) => m.chart).filter(Boolean);
      console.log(`${name}｜${question}`);
      for (const c of charts) console.log(`   ${c.title ?? c.kind}：${c.panels?.map((p) => `${p.mark === "capacity" ? "drive" : p.mark}${p.columns ? `(${p.cols?.[0]?.class ? "kinds" : p.spans ? "ages" : "folders"})` : ""}${p.color && p.mark !== "tree" ? `[${p.color}]` : ""}`).join("、") ?? c.kind}${c.off ? "（标题对不上）" : ""}`);
      for (const m of now.filter((x) => x.role === "tool" && !x.ok)) console.log(`   没成 ${m.name}：${m.text.slice(0, 260)}`);
      const last = now.findLast((m) => m.role === "assistant");
      console.log(`   ${last?.error ? `出错：${JSON.stringify(last.error)}` : `答了 ${textOf(last ?? { parts: [] }).length} 字`}`);
    }
    console.log(`   ${name} 花了 $${(gateway.here() - before).toFixed(4)}`);
  }
} finally {
  const dir = join(base, "results", o.tag);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "对话.json"), JSON.stringify(out));
  console.log(`这次花了 $${gateway.here().toFixed(4)}，一共 $${gateway.spent.toFixed(4)}。对话：${join(dir, "对话.json")}`);
  await b?.close();
  await gateway.close();
}
process.exit(0);
