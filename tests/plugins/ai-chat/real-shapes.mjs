// 用真的 Claude 看「图跟着数据走」：六种样子差得很远的盘（shapes.mjs，全是造的），各问一次「分析一下」，
// 看画的图是不是各不相同。要花钱，不进 CI，没给密钥就跳过；不开窗口，不扫描任何真的文件夹。
//   node tests/plugins/ai-chat/real-shapes.mjs --cli <spaceknife-cli> --work <文件夹> --env <有密钥的文件>
//        [--sums]（改问几道要算的题：看它用不用算式工具，数对不对）
//        [--budget 5] [--model haiku] [--runs 1] [--question 分析一下] [--only 名字,…] [--tag 名字]
// 工具的说明是真的程序的，答复由造的盘给；花费和 real.mjs 记在同一本账上。程序的数据放在 --work 下的
// tmp-…，跑完留着，自己清。

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { openBackend } from "./backend.mjs";
import { keyFrom, startGateway } from "./gateway.mjs";
import { SHAPES } from "./shapes.mjs";
import { surveying } from "./survey.mjs";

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
    sums: { type: "boolean", default: false },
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

/** 要算的题：在哪种盘上问、问什么、对的数（从造的盘里算出来）。 */
const size = (d, path) => d.tools.describe.run({ path }).size_on_disk;
const SUMS = [
  ["相近的项目", "run-01、run-04 和 run-07 三个文件夹合起来多大？占整个 work 的百分之几？", (d) => [["size", ["run-01", "run-04", "run-07"].reduce((n, x) => n + size(d, `${d.HOME}\\${x}`), 0)], ["share", (100 * ["run-01", "run-04", "run-07"].reduce((n, x) => n + size(d, `${d.HOME}\\${x}`), 0)) / size(d, d.HOME)]]],
  ["相近的项目", "把每个项目里的 cache 都清掉，work 还剩多大？", (d) => [["size", size(d, d.HOME) - d.tools.cleanup_candidates.run({}).size_on_disk]]],
  ["游戏库", "Starfall 比 Night Drift 大多少？是它的几倍？", (d) => [["size", size(d, "F:\\games\\Starfall") - size(d, "F:\\games\\Night Drift")]]],
  ["照片库", "2024、2025、2026 三年平均每年多少？所有照片平均每个文件多大？", (d) => [["size", ["2024", "2025", "2026"].reduce((n, x) => n + size(d, `${d.HOME}\\${x}`), 0) / 3], ["size", size(d, d.HOME) / d.tools.describe.run({}).files]]],
  ["巨大的虚拟磁盘", "linux 文件夹和 linux\\ext4.vhdx 加起来多大？", (d) => [["size", size(d, "E:\\vm\\linux")]]],
  ["巨大的虚拟磁盘", "windows 和 iso 两个文件夹都清掉以后，E 盘能空出多少？", (d) => [["size", d.tools.list_drives.run({}).drives.at(-1).free + size(d, "E:\\vm\\windows") + size(d, "E:\\vm\\iso")]]],
];

/** 问一次，记下画了什么。 */
async function ask(name, d, model, round, list, real, question = o.question, right = null) {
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
  const chat = { id: name, title: "", summary: null, messages: [userMessage(question, { scan_id: "s1", folder: d.HOME, selected: "", filter: "" })] };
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
  // 对的数，回答里有没有（按写出来的位数）
  const { numbersOf, near, doubtful, sourcesOf } = await core("numbers.js");
  const said = numbersOf(answers.map(textOf).join("\n"));
  const calls = answers.flatMap((m) => m.parts.filter((p) => p.type === "call").map((p) => ({ name: p.name, args: p.args })));
  return {
    question,
    right: right?.map(([kind, value]) => ({ kind, value, there: said.some((n) => n.kind === kind && near([value], n)) })) ?? null,
    sums: calls.filter((c) => c.name === "calc").flatMap((c) => c.args.formulas ?? []),
    loose: doubtful(answers.map(textOf).join("\n\n"), sourcesOf(chat.messages)),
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
  for (let round = 1; o.sums && round <= Number(o.runs); round++) {
    for (const [name, question, right] of SUMS) {
      const d = SHAPES[name];
      const r = await ask(name, d, model, round, list, real, question, right(d));
      out.push(r);
      console.log(`${question}\n   ${r.right.map((x) => `${x.there ? "✓" : "✗"} 应该是 ${x.kind === "share" ? `${x.value.toFixed(1)}%` : `${(x.value / 2 ** 30).toFixed(2)} GB`}`).join("，")}｜算式 ${r.sums.length} 条｜没核对上的数 ${Object.keys(r.loose).join("、") || "没有"}｜没成的调用 ${r.failed.length}｜$${r.usd.toFixed(4)}`);
    }
  }
  if (o.sums) console.log(`${out.length} 道题：用了算式的 ${out.filter((r) => r.sums.length).length} 道；要的数全对的 ${out.filter((r) => r.right.every((x) => x.there)).length} 道`);
  for (let round = 1; !o.sums && round <= Number(o.runs); round++) {
    for (const [name, plain] of Object.entries(SHAPES)) {
    const d = surveying(plain); // （插件自己会用 survey 一次问完，和真的程序一样）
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
  writeFileSync(join(dir, "全文.md"), out.map((r) => `# ${r.name} ${r.round}\n\n问：${r.question}\n\n算式：${JSON.stringify(r.sums)}\n\n图：${r.marks.join("、")}（${r.order}）\n\n看相：\n${r.saw.map((x) => `- ${x.found} ${JSON.stringify(x.panel ?? x.panels ?? null)}`).join("\n")}\n\n没成：${r.failed.join("\n")}\n\n${r.answer}\n`).join("\n"));
  console.log(`这次花了 $${gateway.here().toFixed(4)}，一共 $${gateway.spent.toFixed(4)}。全文：${join(dir, "全文.md")}`);
  await b?.close();
  await gateway.close();
}
process.exit(0);
