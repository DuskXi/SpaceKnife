// 用真的 Claude 看「图跟着数据走」：六种样子差得很远的盘（shapes.mjs，全是造的），各问一次「分析一下」，
// 看画的图是不是各不相同。要花钱，不进 CI，没给密钥就跳过；不开窗口，不扫描任何真的文件夹。
//   node tests/plugins/ai-chat/real-shapes.mjs --cli <spaceknife-cli> --work <文件夹> --env <有密钥的文件>
//        [--budget 5] [--model haiku] [--runs 1] [--question 分析一下] [--only 名字,…] [--tag 名字]
// 工具的说明是真的程序的，答复由造的盘给；花费和 real.mjs 记在同一本账上。程序的数据放在 --work 下的
// tmp-…，跑完留着，自己清。

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { openBackend } from "./backend.mjs";
import { keyFrom, startGateway } from "./gateway.mjs";
import { SHAPES } from "./shapes.mjs";

const { values: o } = parseArgs({
  options: {
    cli: { type: "string" },
    work: { type: "string" },
    env: { type: "string" },
    budget: { type: "string", default: "5" },
    model: { type: "string", default: "haiku" },
    runs: { type: "string", default: "1" },
    question: { type: "string", default: "分析一下" },
    only: { type: "string" },
    tag: { type: "string", default: "shapes" },
  },
});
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
const out = [];
let b = null;

/** 问一次，记下画了什么。 */
async function ask(name, d, model, round, list, real) {
  const { run } = await core("agent.js");
  const { userMessage, textOf } = await core("messages.js");
  const { byPurpose } = await core("design.js");
  const drives = { name: "list_drives", description: "The drives of this computer: size, used and free space.", input_schema: { type: "object", properties: {} } };
  globalThis.sk = {
    ...real,
    // 插件连的是本机的转发口；算钱要看主机名，这里说出真正去的地方
    endpoints: { ...real.endpoints, get: async (id) => (id === "claude" ? { host: "api.anthropic.com", reach: "public" } : real.endpoints.get(id)) },
    tools: {
      list: async () => [...list.filter((t) => t.name in d.tools && t.name !== "list_drives"), drives],
      call: async (t, a) => structuredClone(d.tools[t].run(a)),
    },
  };
  const chat = { id: name, title: "", summary: null, messages: [userMessage(o.question, { scan_id: "s1", folder: d.HOME, selected: "", filter: "" })] };
  const before = gateway.here();
  await run(chat, { changed() {} });
  const tools = chat.messages.filter((m) => m.role === "tool");
  const charts = tools.map((m) => m.chart).filter(Boolean);
  const answers = chat.messages.filter((m) => m.role === "assistant");
  const markOf = (p) => (p.mark ? `${p.mark}${p.same ? "/同名" : p.spans ? "/多旧" : p.axis === "time" ? "/时间" : ""}` : p.kind);
  const seen = (m) => {
    try {
      return JSON.parse(m.text).stands_out ?? [];
    } catch {
      return [];
    }
  };
  return {
    name,
    round,
    error: answers.at(-1)?.error ?? null,
    marks: charts.flatMap((c) => c.panels ?? [c]).map(markOf),
    purpose: charts.some(byPurpose),
    more: chat.messages.some((m) => m.role === "more"),
    order: chat.messages.flatMap((m) => (m.role === "assistant" && textOf(m).trim() ? ["字"] : m.chart ? ["图"] : [])).join(""),
    failed: tools.filter((m) => !m.ok).map((m) => `${m.name}: ${m.text.slice(0, 300)}`),
    saw: tools.flatMap(seen),
    answer: answers.map(textOf).filter(Boolean).join("\n\n"),
    drawn: charts,
    usd: gateway.here() - before,
  };
}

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
  console.log(`模型：${model}；已经花了 $${gateway.spent.toFixed(3)}，上限 $${o.budget}`);
  for (let round = 1; round <= Number(o.runs); round++) {
    for (const [name, d] of Object.entries(SHAPES)) {
      if (o.only && !o.only.split(",").includes(name)) continue;
      const r = await ask(name, d, model, round, list, real);
      out.push(r);
      console.log(`${name} ${round}：${r.marks.join("、") || "没有图"}｜按用途 ${r.purpose ? "有" : "没有"}｜次序 ${r.order}｜没成的调用 ${r.failed.length}${r.more ? "｜补了一次" : ""}｜$${r.usd.toFixed(4)}${r.error ? `｜✗ ${r.error.kind}` : ""}`);
    }
    const sets = out.filter((r) => r.round === round).map((r) => [...new Set(r.marks)].sort().join("+"));
    console.log(`第 ${round} 遍：${sets.length} 种盘，画了 ${new Set(sets).size} 组不同的图`);
  }
} finally {
  const dir = join(base, "results", o.tag);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "结果.json"), JSON.stringify(out, null, 1));
  writeFileSync(join(dir, "全文.md"), out.map((r) => `# ${r.name} ${r.round}\n\n图：${r.marks.join("、")}（${r.order}）\n\n看相：\n${r.saw.map((x) => `- ${x}`).join("\n")}\n\n没成：${r.failed.join("\n")}\n\n${r.answer}\n`).join("\n"));
  console.log(`这次花了 $${gateway.here().toFixed(4)}，一共 $${gateway.spent.toFixed(4)}。全文：${join(dir, "全文.md")}`);
  await b?.close();
  await gateway.close();
}
process.exit(0);
