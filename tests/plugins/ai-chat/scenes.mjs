// look.mjs 要截的画面。数据是造的。每个画面：scan（正在看哪里）、store（存着的对话和设置）、sizes、act（截之前
// 在页面里做的事，可以用 sleep）、hover（把鼠标放到哪）。

import { readFileSync } from "node:fs";

import { design } from "../../../plugins/spaceknife.ai-chat/web/core/design.js";
import * as disk from "./disk.mjs";
import { MIXED } from "./mixed.mjs";
import { SHAPES } from "./shapes.mjs";
import { chartOf, collect, toModel } from "../../../plugins/spaceknife.ai-chat/web/core/charts.js";


// 模型自己设计的图：真的走一遍 core/design.js，数字来自造出来的一块盘
const made = async (args, { tools } = disk) => {
  const was = globalThis.sk;
  globalThis.sk = { tools: { call: async (name, a) => tools[name].run(a) } };
  try {
    return await design({ scan_id: tools.list_scans.run().scans[0].scan_id, ...args }, { now: disk.NOW, missing: [] });
  } finally {
    globalThis.sk = was;
  }
};
const D = disk.HOME;
const DESIGNS = {
  估算: [
    await made({ title: "重复的模型还占着 40 GB", panels: [{ mark: "bars", data: [{ from: "total", path: `${D}\\envs` }, { from: "total", path: `${D}\\runs`, name: "训练" }, { from: "calc", name: "重复的模型", formula: "40 GB", why: "每个模型常常存两份" }, { from: "calc", name: "旧环境的一半", formula: `size('${D}\\envs') * 0.5` }, { from: "calc", name: "两样一起", formula: `size('${D}\\envs', '${D}\\runs')` }] }] }),
  ],
  同名: [
    await made({ title: "九个项目里装着同样的东西", panels: [{ mark: "heat", data: [{ from: "children" }], columns: "folders" }] }, SHAPES.相近的项目),
    await made({ title: "日志每个月都在堆", panels: [{ mark: "area", data: [{ from: "months" }], running: true }, { mark: "waterfall", data: [{ from: "total" }, { from: "cleanup" }] }] }, SHAPES.越堆越多的日志),
  ],
  分组: [
    await made({ title: "训练用的盘都放了什么", panels: [{ mark: "strip", data: [{ from: "matches", query: "*" }], groups: [{ name: "训练检查点", match: ["*.ckpt"] }, { name: "下载的模型", match: [`${D}\\models`] }, { name: "旧版的环境", match: ["old-py38", "torch21"] }, { name: "数据集", match: ["datasets"] }], highlight: ["训练检查点"] }] }),
    await made({ title: "清理以后剩多少", panels: [{ mark: "waterfall", data: [{ from: "total", name: "现在" }, { from: "total", path: `${D}\\envs\\old-py38`, name: "旧的环境", minus: true }, { from: "total", query: "*.ckpt;m>200d", name: "半年前的检查点", minus: true }] }] }),
    await made({ title: "还能再省的", panels: [{ mark: "bars", data: [{ from: "total", path: `${D}\\envs`, name: "旧环境" }, { from: "estimate", name: "重复的模型", bytes: 40 * 2 ** 30 }] }] }),
  ],
  时间: [
    await made({ title: "检查点是什么时候留下的", panels: [{ mark: "area", data: [{ from: "months", query: "*.ckpt", step: "month" }], notes: [{ at: "2026-05", text: "加了数据" }, { at: "2026-07", text: "换了新模型" }] }] }),
    await made({ title: "越攒越多", panels: [{ mark: "line", data: [{ from: "months", step: "quarter" }], running: true }] }),
    await made({ title: "又大又旧的文件", panels: [{ mark: "scatter", data: [{ from: "matches", query: "*" }], highlight: ["images.tar"], notes: [{ at: "images.tar", text: "很久没动过" }] }] }),
  ],
  组成: [
    await made({ title: "最大的一批文件", panels: [{ mark: "tree", data: [{ from: "files" }], top: 14 }] }),
    await made({ title: "各个文件夹里是什么", panels: [{ mark: "heat", data: [{ from: "children" }], columns: "kinds" }] }),
    await made({ title: "多久没动过", panels: [{ mark: "heat", data: [{ from: "children" }], columns: "ages" }] }),
  ],
  容量: [
    await made({ title: "这个盘还装得下多少", panels: [{ mark: "capacity", data: [{ from: "total", path: `${D}\\models`, name: "下载的模型" }, { from: "total", path: `${D}\\datasets`, name: "数据集" }, { from: "cleanup" }] }] }),
    await made({ title: "文件都有多大", panels: [{ mark: "histogram", data: [{ from: "sizes" }] }] }),
    await made({ title: "多久没动过", panels: [{ mark: "histogram", data: [{ from: "ages" }], highlight: ["一到两年"], notes: [{ at: "一到两年", text: "多半是旧模型" }] }] }),
    await made({ title: "检查点每月攒多少", panels: [{ mark: "histogram", data: [{ from: "months", query: "*.ckpt" }], notes: [{ at: "2026-07", text: "换了新模型" }] }] }),
  ],
  日历: [
    await made({ title: "哪几个月攒下的", panels: [{ mark: "calendar", data: [{ from: "months" }] }] }),
    await made({ title: "7 月是哪几天", panels: [{ mark: "calendar", data: [{ from: "days", month: "2026-07" }] }] }),
    await made({ title: "最近五周", panels: [{ mark: "calendar", data: [{ from: "days" }] }] }),
  ],
  流向: [
    await made({ title: "各个文件夹里是哪类文件", panels: [{ mark: "flow", data: [{ from: "children" }] }] }),
    await made({ title: "每件事用的是哪类文件", panels: [{ mark: "flow", data: [{ from: "total", name: "训练", paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", name: "素材", path: `${D}\\datasets` }, { from: "total", path: `${D}\\models` }], highlight: ["训练"] }] }),
  ],
  新画法一: [
    await made({ title: "这台电脑的盘", panels: [{ mark: "drives" }] }),
    await made({ title: "从里到外装着什么", panels: [{ mark: "flame", data: [{ from: "children" }], levels: 3 }] }),
    await made({ title: "哪个项目什么时候动过", panels: [{ mark: "polar", data: [{ from: "children", path: `${D}\\runs` }], levels: 2, color: "ages" }] }),
  ],
  新画法二: [
    await made({ title: "每个文件夹里是什么、放了多久", panels: [{ mark: "stack", title: "各是哪类", data: [{ from: "children" }], columns: "kinds" }, { mark: "stack", title: "放了多久", data: [{ from: "children" }], columns: "ages" }] }),
    await made({ title: "几个文件就占了大半", panels: [{ mark: "pareto", data: [{ from: "files" }], color: "ages", top: 8 }] }),
  ],
  新画法三: [
    await made({ title: "和上次比，谁动了", panels: [{ mark: "before_after", data: [{ from: "changes", older_scan_id: "old" }] }] }),
    await made({ title: "又大又久、又小又挤的", panels: [{ mark: "scatter", data: [{ from: "children" }], color: "kinds" }] }, SHAPES.相近的项目),
    await made({ title: "一个多了，一个少了", panels: [{ mark: "bars", data: [{ from: "calc", name: "runs 比 envs", formula: `size('${D}\\runs') - size('${D}\\envs')` }, { from: "calc", name: "envs 比 datasets", formula: `size('${D}\\envs') - size('${D}\\datasets')` }] }] }),
    await made({ title: "按放了多久上色", panels: [{ mark: "bars", data: [{ from: "files" }], color: "ages", top: 6 }] }),
  ],
  混杂一: [
    await made({ title: "删掉旧系统腾出来的，一个月又满了", panels: [{ mark: "waterfall", data: [["四周前", "size('scan-then::C:\\')"], ["删了旧系统", "size('C:\\Windows.old') - size('scan-then::C:\\Windows.old')"], ["编译产物", "size('C:\\Users\\lenny\\code') - size('scan-then::C:\\Users\\lenny\\code')"], ["聊天的图片视频", "size('C:\\Users\\lenny\\AppData\\Local\\Chat') - size('scan-then::C:\\Users\\lenny\\AppData\\Local\\Chat')"], ["现在", "size('C:\\')"]].map(([name, formula]) => ({ from: "calc", name, formula })) }] }, MIXED.系统盘),
    await made({ title: "几个文件就占了大半", panels: [{ mark: "pareto", data: [{ from: "files" }], color: "kinds" }] }, MIXED.工作盘),
  ],
  混杂二: [
    await made({ title: "又大又久没碰的在左上角", panels: [{ mark: "scatter", data: [{ from: "matches", query: ">1gb" }], color: "kinds" }] }, MIXED.系统盘),
    await made({ title: "C 盘最紧", panels: [{ mark: "drives", highlight: ["C:"] }] }, MIXED.系统盘),
    await made({ title: "藏在哪几层", panels: [{ mark: "polar", data: [{ from: "children" }], levels: 3 }] }, MIXED.资料盘),
  ],
  并排: [
    await made({ title: "这一阵变了多少", panels: [{ mark: "bars", title: "哪些变了", data: [{ from: "changes", older_scan_id: "old" }] }, { mark: "waterfall", title: "从以前到现在", data: [{ from: "changes", older_scan_id: "old" }] }, { mark: "strip", title: "按类别", data: [{ from: "kinds" }] }, { mark: "bars", title: "按时间", data: [{ from: "ages" }] }] }),
  ],
};

const by = { service: "claude", model: "claude-sonnet-5-6" };
const at = Date.UTC(2026, 11, 28, 9);
export const scan = { scan_id: "s1", folder: "C:\\Users\\lenny\\Projects", selected: "", filter: "", filter_syntax: "skf" };
const settings = { service: "claude", models: { claude: by.model }, options: {}, extra: "" };
const models = { data: [["claude-opus-5-6", "Claude Opus 5.6"], ["claude-sonnet-5-6", "Claude Sonnet 5.6"], ["claude-haiku-5-5", "Claude Haiku 5.5"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"]].map(([id, display_name]) => ({ type: "model", id, display_name, max_input_tokens: 1e6, max_tokens: 64000, capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true } }, thinking: { supported: true, types: { adaptive: { supported: true }, disabled: { supported: false } } } } })) };

let n = 0;
export const user = (text, view = scan) => ({ id: `m${n++}`, role: "user", at, text, view });
export const answer = (...parts) => ({ id: `m${n++}`, role: "assistant", at, by, to: "claude api.anthropic.com", parts, stop: parts.some((p) => p.type === "call") ? "tools" : "end", usage: { input: 9000, output: 400 } });
export const text = (t) => ({ type: "text", text: t });
export const call = (id, name, args) => ({ type: "call", id, name, args });
export const result = (id, name, v, more = {}) => ({ id: `m${n++}`, role: "tool", at, call: id, name, ok: true, text: typeof v === "string" ? v : JSON.stringify(v), ...more });
/** 存着一个对话，打开就是它。 */
export const kept = (messages, more = {}, set = {}) => ({ settings: { ...settings, ...set }, open: "c1", chats: [{ id: "c1", title: "空间都用在哪", named: false, created: at, updated: at, pieces: 1, bytes: 1000 }], "chat/c1/0": { summary: null, used: { tokens: 18_000, limit: 1_000_000, exact: true }, to: "claude api.anthropic.com", messages, ...more } });

const talk = () => [
  user("什么最占地方？"),
  answer({ type: "thinking", text: "先看看这个文件夹。" }, call("a", "describe", { scan_id: "s1", path: scan.folder })),
  result("a", "describe", { path: scan.folder }),
  answer(text("最大的是 `C:\\Users\\lenny\\Projects\\engine\\target`，2.8 GB，是 Rust 的构建产物，重新编译就有。\n\n要腾地方的话，先在 `C:\\Users\\lenny\\Projects\\engine` 里运行 `cargo clean`。")),
];
// ------------------------------------------------------------------ 图表：数字走插件真的收集代码
const GB = 2 ** 30;
const home = "C:\\Users\\lenny";
const item = (name, gb, more = {}) => ({ name, path: `${home}\\${name}`, kind: "dir", size_on_disk: Math.round(gb * GB), ...more });
const items = [["Projects", 86.2], ["AppData", 64.8], ["Videos", 41], ["Downloads", 33.5], ["Photos", 21.4], ["VMs", 18.9], ["Documents", 6.1], ["Music", 3.2], ["OneDrive", 1.1], ["Desktop", 0.4]].map(([a, b]) => item(a, b));
const older = [["Projects", 61.7], ["AppData", 66.9], ["Videos", 41], ["Downloads", 58.3], ["Photos", 20.2], ["VMs", 9.4], ["Documents", 6.1], ["Music", 3.2], ["OneDrive", 1.1], ["Temp-export", 4.4]].map(([a, b]) => item(a, b));
const folder = { path: home, kind: "dir", size_on_disk: Math.round(279.4 * GB), files: 812_334 };
const said = {
  list_children: (a) => (a.scan_id === "s0" ? { folder: { ...folder, size_on_disk: Math.round(272.3 * GB) }, total: 10, items: older } : { folder, total: 23, items }),
  describe: () => ({ ...folder, item_count: 23, largest_items: items, by_class: [["video", 71], ["code", 58.2], ["archive", 47.9], ["exec", 36.6], ["data", 24], ["image", 22.3], ["other", 12.6], ["doc", 4.1], ["audio", 2.7]].map(([c, n]) => ({ class: c, size_on_disk: Math.round(n * GB), files: 100 })) }),
  cleanup_candidates: () => ({ under: home, count: 14, size_on_disk: 63.4 * GB, candidates: [["Projects\\engine\\target", 22.8, "Rust 构建输出"], ["AppData\\Local\\npm-cache", 9.7, "npm 缓存"], ["AppData\\Local\\pip\\cache", 8.2, "pip 缓存"], ["Projects\\shop-web\\node_modules", 6.1, "node_modules 依赖目录"], ["AppData\\Local\\Temp", 5.5, "临时文件"], ["Projects\\ml-notes\\.venv", 4.9, "Python 虚拟环境"]].map(([n, gb, what]) => ({ ...item(n, gb), what, cleanup: "safe" })) }),
  find: (a) => ({ under: home, query: a.query, matching_files: 40, matching_size_on_disk: { "m>30d": 214, "m>180d": 151, "m>365d": 96, "m>730d": 40, "m>1825d": 11 }[a.query] * GB, results: [] }),
};
globalThis.sk ??= { tools: { call: async (name, a) => said[name](a) } };
const draw = (args) => collect({ scan_id: "s1", path: home, ...args });
const [share, ranking, types, age, changes] = await Promise.all([draw({ kind: "share" }), draw({ kind: "ranking", of: "cleanup" }), draw({ kind: "types" }), draw({ kind: "age" }), draw({ kind: "changes", older_scan_id: "s0" })]);
const drawn = (id, c) => result(id, "chart", toModel(c), { chart: c });
const charts = (list) => () => list.flatMap(([ask, c, words], i) => [user(ask, { ...scan, folder: home }), answer(call(`c${i}`, "chart", { kind: c.kind, scan_id: "s1", path: home })), drawn(`c${i}`, c), answer(text(words))]);

const WIDTHS = [[320, 620], [400, 700], [600, 620]];
const type = (t) => `const b = document.querySelector(".composer textarea"); b.value = ${JSON.stringify(t)}; b.dispatchEvent(new Event("input")); b.focus();`;

/** Claude 的一次回复，一段一段地来：`parts` 是 ["thinking" | "text", 文字] 或 ["call", 名字, 参数]。 */
const flows = (parts, { wait = 300, pause = 40, input = 6200 } = {}) => {
  const say = (v) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
  const out = [[wait, say({ type: "message_start", message: { usage: { input_tokens: input, output_tokens: 1 } } })]];
  parts.forEach(([kind, x, args], index) => {
    out.push([0, say({ type: "content_block_start", index, content_block: kind === "call" ? { type: "tool_use", id: `t${index}`, name: x, input: {} } : { type: kind, [kind]: "" } })]);
    const all = kind === "call" ? JSON.stringify(args) : x;
    for (let i = 0; i < all.length; i += 4) out.push([pause, say({ type: "content_block_delta", index, delta: kind === "call" ? { type: "input_json_delta", partial_json: all.slice(i, i + 4) } : { type: `${kind}_delta`, [kind]: all.slice(i, i + 4) } })]);
    out.push([0, say({ type: "content_block_stop", index })]);
  });
  out.push([0, say({ type: "message_delta", delta: { stop_reason: parts.at(-1)[0] === "call" ? "tool_use" : "end_turn" }, usage: { output_tokens: 180 } }) + say({ type: "message_stop" })]);
  return out;
};
const asks = (ms, more = "") => `${type("这里面都是些什么？")} document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await sleep(${ms}); ${more}`;
const thinks = "先看看这个文件夹里最大的几样是什么，再决定要不要往下走。".repeat(6);
const lately = { scan, models, sizes: [[320, 620], [460, 700]], tools: [{ name: "describe", description: "", input_schema: { type: "object", required: ["scan_id", "path"], properties: { scan_id: { type: "string" }, path: { type: "string" } } } }], results: { describe: { path: "C:\\Users\\lenny\\Projects", size: 92_556_000_000, files: 412_000 } } };
const looksUp = ["call", "describe", { scan_id: "s1", path: "C:\\Users\\lenny\\Projects" }];

export const SCENES = {
  "正文-数字的记号": { scan, models, sizes: [[320, 420], [460, 420]], store: kept([user("清掉以后还剩多少？", { ...scan, folder: home }), answer(call("k", "calc", { scan_id: "s1", formulas: ["剩下 = size('C:\\\\') - cleanup('C:\\\\')"] })), { ...result("k", "calc", { results: [{ name: "剩下", is: "412 GB" }] }) }, { ...answer(text("清掉以后还剩 412 GB。重复的照片大约再省 60 GB，微信的缓存一般有 15 GB 左右。")), numbers: { "60 GB": "est", "15 GB": "unknown" } }]) },
  "实时-在读": { ...lately, store: kept(talk()), stream: [flows([["text", "好。"]], { wait: 9000 })], act: asks(3600) },
  "实时-在想": { ...lately, store: kept(talk()), stream: [flows([["thinking", thinks]])], act: asks(1700) },
  "实时-在写要查什么": { ...lately, store: kept(talk()), stream: [flows([["call", looksUp[1], looksUp[2]]], { pause: 260 })], act: asks(2600) },
  "实时-在写": { ...lately, store: kept(talk()), stream: [flows([["text", "这里面主要是编译的产物和依赖。".repeat(20)]])], act: asks(2300, `document.querySelector(".gauge").click(); await sleep(300);`) },
  "实时-答完": { ...lately, store: kept([]), sizes: [[320, 900], [460, 900]], stream: [flows([["thinking", thinks.slice(0, 60)], looksUp], { pause: 5 }), flows([["text", "主要是编译的产物，一共 86.2 GB。"]], { pause: 20, input: 6900 })], act: asks(3200, `document.querySelector(".took").click(); document.querySelector(".gauge").click(); await sleep(300);`) },
  "没成-长的一行": { scan, models, sizes: [[320, 700], [460, 700]], store: kept([user("画一张", { ...scan, folder: home }), answer(call("x", "design_chart", { title: "t", panels: [{ mark: "bars", data: "a".repeat(600) }] })), { role: "tool", id: "tx", call: "x", name: "design_chart", ok: false, text: JSON.stringify({ error: "x".repeat(900), call: { panels: ["C:\\Users\\lenny\\".repeat(40)] } }) }, answer(text("没画成。"))]), act: `document.querySelectorAll("details").forEach((d) => (d.open = true)); await sleep(100); const w = document.documentElement.clientWidth; const wide = [...document.querySelectorAll(".log *")].filter((e) => e.getBoundingClientRect().right > w + 1 || (e.tagName === "PRE" && e.scrollWidth > e.clientWidth + 1)); return wide.length ? "撑宽了：" + wide[0].className + wide[0].tagName : "";` },
  输入区: { scan, store: kept(talk()), models, sizes: WIDTHS },
  "输入区-写着字": { scan: { ...scan, selected: "C:\\Users\\lenny\\Projects\\engine\\target\\debug\\deps\\engine.pdb", filter: "*.pdb;>100mb" }, store: kept(talk()), models, sizes: WIDTHS, act: type("这个文件是什么？\n如果删掉的话，下一次编译要多久，会不会丢东西？\n还有没有别的像这样的文件？") },
  "输入区-用量": { scan, store: kept(talk()), models, sizes: [[320, 620], [400, 700]], hover: ".gauge" },
  "输入区-快满": { scan, store: kept(talk(), { used: { tokens: 27_600, limit: 32_768, exact: true } }), models, sizes: [[320, 620], [400, 700]] },
  "输入区-不带位置": { scan, store: kept(talk()), models, act: `document.querySelector(".tag button").click(); document.activeElement.blur();` },
  "输入区-选型号": { scan, store: kept(talk()), models, sizes: [[320, 620], [400, 700]], act: `document.querySelector(".model").click(); await sleep(200);` },
  "图-占比": { scan, store: kept(charts([["空间都用在哪？", share, "`Projects` 和 `AppData` 合起来过半。前者多半是构建产物和依赖，后者主要是各种缓存。"]])()), models, sizes: WIDTHS },
  "图-能清理的": { scan, store: kept(charts([["哪些能清？", ranking, "最大的一块是 `engine\\target`，重新编译就有，用 `cargo clean` 清。"]])()), models, sizes: WIDTHS, act: `document.querySelector(".log").scrollTop = 0;` },
  "图-类别和时间": { scan, store: kept(charts([["都是些什么文件？", types, "视频和代码最多。"], ["有多少很久没动过？", age, "三分之一以上一年多没改过。"]])()), models, sizes: [[320, 1000], [400, 1000]] },
  "图-变化": { scan, store: kept(charts([["和上个月比多了什么？", changes, "`Projects` 长得最多，`Downloads` 清掉了一批。"]])()), models, sizes: WIDTHS },
  "花费-在线": {
    scan, models, hover: ".gauge", sizes: [[320, 620], [400, 700]],
    store: kept([user("什么最占地方？", { ...scan, folder: home }), { ...answer(text("最大的是 `Projects`，86.2 GB，其次是 `AppData`。")), cost: { usd: 0.0123, rate: [2, 10, 0.1, 2.5], from: "list", date: "2026-12-28" } }], { spent: { usd: 0.0341 } }),
  },
  "花费-本机": {
    scan, models,
    store: kept([user("什么最占地方？", { ...scan, folder: home }), { ...answer(text("最大的是 `Projects`，86.2 GB，其次是 `AppData`。")), by: { service: "ollama", model: "qwen3:8b" }, cost: { saved: 0.0031, rate: [0.1, 0.5, 0.01, 0.125], from: "anthropic/claude-haiku-5-5", date: "2026-12-28" } }], { spent: { saved: 0.0031 } }),
  },
  "花费-设置": {
    scan, models, sizes: [[320, 1000], [400, 1000]],
    store: { ...kept(talk()), spent: { "2026-12": { "api.anthropic.com claude-sonnet-5-6": { usd: 1.0841, asked: 132, input: 962_000, output: 54_000 }, "api.anthropic.com claude-haiku-5-5": { usd: 0.0834, asked: 187, input: 1_370_000, output: 76_000, least: true }, "127.0.0.1:11434 qwen3:8b": { saved: 0.0712, asked: 41, input: 512_000, output: 21_000 }, "api.example.com some-model": { asked: 3, input: 21_000, output: 900 } }, "2026-11": { "127.0.0.1:11434 qwen3:8b": { saved: 0.02, asked: 9, input: 100_000, output: 5000 } } } },
    act: `document.querySelector("[aria-label='设置']").click(); await sleep(400); const e = [...document.querySelectorAll("h3")].find((x) => x.textContent === "花费"); e.scrollIntoView();`,
  },
  "记号-不认得": {
    scan, models,
    store: kept([user("什么最占地方？", { ...scan, folder: home }), answer(call("a", "list_children", { scan_id: "s1", path: home })), result("a", "list_children", { folder, items }), { ...answer(text("`Projects` 最大，里面多半是构建产物。\n\n| 可以清理的 | 大小 | 说明 |\n|---|---|---|\n| `AppData` | 64.8 GB | 各种缓存 |\n| `Downloads` | 33.5 GB | 下载过的安装包，用不着了 |")), unsure: [{ path: `${home}\\Downloads` }, { path: `${home}\\AppData` }, { path: `${home}\\Projects`, what: "Git 仓库数据", cleanup: "keep" }] }]),
  },
  "引用-输入框": {
    scan, models, sizes: [[320, 700], [400, 700]], store: { settings },
    act: `sk.fire("quote", { scan_id: "s1", items: [{ path: "C:\\\\Users\\\\lenny\\\\Projects\\\\ml-notes\\\\data\\\\checkpoints", kind: "dir", size_on_disk: 41e9 }, { path: "C:\\\\Users\\\\lenny\\\\Downloads\\\\ubuntu-24.04-desktop-amd64.iso", kind: "file", size_on_disk: 6.1e9 }, { path: "C:\\\\Users\\\\lenny\\\\Videos", kind: "dir", size_on_disk: 88e9 }], total: 3 });`,
  },
  "引用-很多项": {
    scan, models, sizes: [[320, 700], [400, 700]],
    store: kept([{ ...user("这几个哪些能删？"), quotes: { items: ["checkpoints", "Downloads", "Videos", "node_modules", "target"].map((n, i) => ({ scan_id: "s1", path: `${home}\\${n}`, kind: "dir", bytes: (9 - i) * 1e10 })), total: 5 } }, answer(text("先看 `checkpoints`。"))]),
    act: `sk.fire("quote", { scan_id: "s1", items: Array.from({ length: 7 }, (_, i) => ({ path: "C:\\\\Users\\\\lenny\\\\Projects\\\\run-" + i, kind: "dir", size_on_disk: (9 - i) * 4e9 })), total: 7 }); document.querySelector(".composer .quote .go").click(); document.querySelector(".question .quote .go").click();`,
  },
  ...Object.fromEntries(
    Object.entries(DESIGNS).map(([name, list]) => [
      `设计-${name}`,
      { scan, models, sizes: name === "并排" ? [[280, 1500], [420, 1100], [760, 900], [1400, 900]] : [[320, 1500], [460, 1500], [760, 900]], store: kept([user("看看训练用的盘", { ...scan, folder: home }), ...list.flatMap((c, i) => [answer(call(`d${i}`, "design_chart", { title: c.title })), { ...result(`d${i}`, "design_chart", {}), chart: c }]), answer(text("检查点占得最多。"))]) },
    ]),
  ),
  // DRAWN=<文件>：真测里模型自己设计的图（results/…/结果.json 里的 drawn），{ 名字: [图, …] }
  ...Object.fromEntries(
    Object.entries(process.env.DRAWN ? JSON.parse(readFileSync(process.env.DRAWN, "utf8")) : {}).map(([name, list]) => [
      `真测-${name}`,
      { scan, models, sizes: [[360, 1500], [760, 900]], store: kept([user(name, { ...scan, folder: home }), ...list.flatMap((c, i) => [answer(call(`d${i}`, "design_chart", { title: c.title })), { ...result(`d${i}`, "design_chart", {}), chart: c }]), answer(text("看图。"))]) },
    ]),
  ),
  // TALKS=<文件>：真测里的整段对话（real-mixed.mjs 存下来的），{ 名字: 消息 }；一问一张
  ...Object.fromEntries(
    Object.entries(process.env.TALKS ? JSON.parse(readFileSync(process.env.TALKS, "utf8")) : {}).flatMap(([name, all]) => {
      const starts = all.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i >= 0);
      return starts.map((from, k) => [`对话-${name}-${k + 1}`, { scan, models, sizes: [[460, 4200]], themes: ["light"], store: kept(all.slice(from, starts[k + 1])) }]);
    }),
  ),
  切换视图: { scan, store: kept([user("能清理的在图上是哪几块？"), answer(call("v", "show", { path: home, visual: "flame", highlight: ["a", "b", "c"] })), result("v", "show", { shown: false }, { later: true }), answer(text("最大的三块是 `engine\\target`、`npm-cache` 和 `pip\\cache`。"))]), models },
  宽的一页: { scan, store: kept(charts([["空间都用在哪？", share, "`Projects` 和 `AppData` 合起来过半。"]])()), models, sizes: [[1200, 800]] },
  "图-指着一段": { scan, store: kept(charts([["空间都用在哪？", share, "看图。"]])()), models, hover: ".strip > span:nth-child(3)" },
  "图-小模型自动画": { scan, store: kept([user("什么最占地方？", { ...scan, folder: home }), answer(call("a", "list_children", { scan_id: "s1", path: home })), result("a", "list_children", { folder }), { ...answer(text("最大的是 `Projects`，86.2 GB，其次是 `AppData`。")), by: { service: "ollama", model: "qwen3:8b" }, chart: chartOf("list_children", { scan_id: "s1" }, said.list_children({})) }]), models },
  "空对话-没有扫描": {
    scan: null, store: { settings }, models, sizes: WIDTHS,
    results: { list_drives: { drives: [{ path: "C:\\", label: "系统", total: 1e12, used: 7.4e11 }, { path: "D:\\", label: "资料", total: 4e12, used: 1.1e12 }, { path: "G:\\", label: "", total: 2e12, used: 1.9e12 }] } },
  },
  "空对话-有扫描": { scan: { ...scan, selected: "C:\\Users\\lenny\\Downloads\\old-laptop-backup.zip" }, store: { settings }, models },
};
