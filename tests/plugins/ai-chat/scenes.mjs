// look.mjs 要截的画面。数据是造的。每个画面：scan（正在看哪里）、store（存着的对话和设置）、sizes、act（截之前
// 在页面里做的事，可以用 sleep）、hover（把鼠标放到哪）。

import { chartOf, collect, toModel } from "../../../plugins/spaceknife.ai-chat/web/core/charts.js";

const by = { service: "claude", model: "claude-sonnet-5-6" };
const at = Date.UTC(2026, 11, 28, 9);
export const scan = { scan_id: "s1", folder: "C:\\Users\\lenny\\Projects", selected: "", filter: "", filter_syntax: "skf" };
const settings = { service: "claude", models: { claude: by.model }, options: {}, extra: "", askFirst: true };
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

export const SCENES = {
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
  "删除篮-先问": {
    scan, models, sizes: [[320, 700], [400, 700]],
    store: { settings }, results: { describe: { path: home, kind: "dir", files: 23_481, size_on_disk: 1.7 * GB, size_on_disk_text: "1.7 GB", modified: "2026-09-29T00:00:00+00:00", about: { what: "Python 虚拟环境" } } },
    act: `const { Log } = await import("/ui/log.js"); const say = (path) => Promise.resolve(path.includes("论文") ? { bytes: 5e7, size: "48.0 MB", modified: "2026-10-29", files: 0, what: "" } : { bytes: 1.8e9, size: "1.7 GB", modified: "2026-09-29", files: 23481, what: "Python 虚拟环境" }); const log = new Log({ look: say, reveal() {}, suggest: () => null }); const m = [{ id: "u", role: "user", at: 1, text: "把没用的放进删除篮" }, { id: "a", role: "assistant", at: 1, by: { service: "claude", model: "claude-sonnet-5-6" }, stop: "tools", parts: [{ type: "call", id: "c", name: "stage_for_deletion", args: { scan_id: "s1", paths: ["C:\\\\Users\\\\lenny\\\\Projects\\\\ml-notes\\\\.venv", "C:\\\\Users\\\\lenny\\\\Documents\\\\论文\\\\论文-定稿.docx"] } }] }, { id: "t", role: "tool", at: 1, call: "c", name: "stage_for_deletion", ok: false, text: "", state: "asking" }]; document.querySelector("main").replaceChildren(log.element); log.show({ id: "x", messages: m }, () => true);`,
  },
  "记号-不认得": {
    scan, models,
    store: kept([user("什么最占地方？", { ...scan, folder: home }), answer(call("a", "list_children", { scan_id: "s1", path: home })), result("a", "list_children", { folder, items }), { ...answer(text("`Projects` 最大，里面多半是构建产物。\n\n| 可以清理的 | 大小 | 说明 |\n|---|---|---|\n| `AppData` | 64.8 GB | 各种缓存 |\n| `Downloads` | 33.5 GB | 下载过的安装包，用不着了 |")), unsure: [`${home}\\Downloads`, `${home}\\AppData`] }]),
  },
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
