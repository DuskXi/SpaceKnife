// 模型调错工具时的容错（core/mend.js、reading.js、lost.js、gone.js）：
//   node --test tests/plugins/ai-chat/miscalls.test.mjs
// 拿好的调用自动变形：多字段、少字段、数字写成文字、数组写成单个、JSON 又包一层、选项写成近义词、路径换写法……
// 每种只有两种结果算对：画出来的数字和好的那次逐项一样；或者没有画、说清楚，给出的改好的调用照着能画。
// 真实的错误调用不进仓库：放在一个文件夹里，用环境变量 SK_MISCALLS 指过来就一起跑，没有就跳过。

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import * as disk from "./disk.mjs";

const core = (f) => import(new URL(`../../../plugins/spaceknife.ai-chat/web/core/${f}`, import.meta.url));
const SCHEMAS = JSON.parse(readFileSync(new URL("schemas.json", import.meta.url), "utf8"));
const calls = [];
globalThis.sk = { tools: { call: async (name, a) => (calls.push([name, a]), structuredClone(disk.tools[name].run(a))) } };
const { design, linesOfPanel, sound } = await core("design.js");
const { mend } = await core("mend.js");
const { lookFor, usual } = await core("lost.js");
const { instead } = await core("gone.js");
const { parseArgs } = await core("messages.js");
const { strictSchema } = await core("reading.js");
const D = disk.HOME;

const draw = async (args) => {
  const [missing, notes] = [[], {}];
  return { chart: await design(args, { now: disk.NOW, missing, notes }), missing, notes };
};
/** 图上的数，不管画成什么样、叫什么。 */
const numbers = (c) => c.panels.map((p) => ({ measure: p.measure, rows: linesOfPanel(p).map((l) => [l.row?.path ?? (l.row?.members?.map((m) => m.path).join("|") || l.row?.query || l.name), Math.round(l.bytes)]) }));

const one = (panel) => ({ scan_id: "s1", title: "这块盘", panels: [panel] });
const GOOD = {
  用途: one({ mark: "strip", data: [{ from: "total", name: "训练", paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", name: "素材", path: `${D}\\datasets` }], rest_of: "" }),
  文件夹: one({ mark: "tree", data: [{ from: "children" }] }),
  最大的文件: one({ mark: "bars", data: [{ from: "files", path: `${D}\\models` }], top: 4 }),
  符合的: one({ mark: "scatter", data: [{ from: "matches", query: "*.ckpt" }] }),
  按月: one({ mark: "area", data: [{ from: "months", query: "*.ckpt", step: "quarter" }] }),
  某月: one({ mark: "calendar", data: [{ from: "days", month: "2026-07" }] }),
  多大: one({ mark: "histogram", data: [{ from: "sizes" }], measure: "files" }),
  多旧: one({ mark: "heat", data: [{ from: "children" }], columns: "ages" }),
  清理后: one({ mark: "waterfall", data: [{ from: "total" }, { from: "cleanup", name: "能再生成的" }] }),
  整盘: one({ mark: "drive", data: [{ from: "total", path: `${D}\\models` }, { from: "cleanup" }, { from: "total", path: `${D}\\runs\\exp1`, could_go: true }] }),
  归类: one({ mark: "strip", data: [{ from: "children" }], groups: [{ name: "环境", match: ["envs"] }, { name: "模型", match: ["models"] }] }),
  几类: one({ mark: "bars", data: [{ from: "total", name: "检查点", query: "*.ckpt" }, { from: "total", name: "权重", query: "*.safetensors" }] }),
  变化: one({ mark: "bars", data: [{ from: "changes", older_scan_id: "old" }] }),
  两块: { scan_id: "s1", title: "两块", panels: [{ mark: "strip", data: [{ from: "kinds" }] }, { mark: "histogram", data: [{ from: "ages" }] }] },
};

/** 走遍一个调用里的每一个对象。 */
function* objects(v, at = []) {
  if (Array.isArray(v)) for (const [i, x] of v.entries()) yield* objects(x, [...at, i]);
  else if (v && typeof v === "object") {
    yield [v, at];
    for (const [k, x] of Object.entries(v)) yield* objects(x, [...at, k]);
  }
}
const at = (v, path) => path.reduce((x, k) => x[k], v);
/** 改一处，得到新的一份。 */
const change = (args, path, f) => {
  const out = structuredClone(args);
  f(at(out, path));
  return out;
};
const SYNONYMS = { strip: ["pie", "Donut", "stacked bar"], tree: ["treemap", "Tree-Map"], bars: ["bar", "bar_chart", "BARS"], heat: ["heatmap"], area: ["area chart"], histogram: ["distribution"], scatter: ["scatter_plot"], drive: ["capacity", "disk"], children: ["folders", "Children"], files: ["file", "largest_files"], kinds: ["types", "kind"], ages: ["age"], sizes: ["size"], months: ["month", "monthly"], days: ["day"], cleanup: ["cleanup_candidates", "cleanable"], matches: ["find"], total: ["totals", "sum"], changes: ["diff"], quarter: ["quarterly"], files_: [] };
const RENAMED = { path: ["folder", "Path", "directory"], paths: ["folders", "Paths"], query: ["filter", "pattern"], from: ["source", "From"], mark: ["type", "chart_type"], name: ["label"], older_scan_id: ["previous_scan_id", "olderScanId"], could_go: ["cleanable", "minus"], data: ["sources"], panels: ["charts"], columns: ["column"], scan_id: ["scanId"], title: ["heading"] };

/** 每种变形：`[种类, 变过的调用, 数字还该一样]`；第三个是 false 的，只许拒绝或者少画一行，不许画错。 */
function* bent(good) {
  for (const [o, path] of objects(good)) {
    for (const extra of [{ color: "red" }, { note: "x" }, { drive: true }, { capacity: true }, { value: 5e9 }, { percentage: "46%" }, { unit: null }, { width: 300 }]) yield ["多一个不影响数据的字段", change(good, path, (x) => Object.assign(x, extra)), true];
    if (path.length) for (const extra of [{ min_size: "1gb" }, { exclude: ["runs"] }, { only: "video" }]) yield ["多一个可能影响数据的字段", change(good, path, (x) => Object.assign(x, extra)), false];
    for (const [k, v] of Object.entries(o)) {
      for (const as of RENAMED[k] ?? []) {
        yield ["字段换了名字", change(good, path, (x) => {
          x[as] = x[k];
          delete x[k];
        }), !(as === "minus" && path.length === 1)];
      }
      for (const as of typeof v === "string" ? (SYNONYMS[v] ?? []) : []) if (["mark", "from", "step", "columns"].includes(k)) yield ["选项写成近义词", change(good, path, (x) => (x[k] = as)), true];
      if (typeof v === "number") yield ["数字写成文字", change(good, path, (x) => (x[k] = String(v))), true];
      if (typeof v === "boolean") yield ["真假写成文字", change(good, path, (x) => (x[k] = String(v))), true];
      if (typeof v === "string" && k !== "rest_of") yield ["一个写成列表", change(good, path, (x) => (x[k] = [v])), true];
      if (Array.isArray(v) && v.length === 1) yield ["列表写成一个", change(good, path, (x) => (x[k] = v[0])), true];
      if (v && typeof v === "object") yield ["里面又是一段 JSON 文字", change(good, path, (x) => (x[k] = JSON.stringify(v))), true];
      if (k === "path" && v.startsWith("D:")) for (const f of [(p) => p.replaceAll("\\", "/"), (p) => `${p}\\`, (p) => p.toUpperCase(), (p) => `"${p}"`, (p) => p.replaceAll("\\", "\\\\"), (p) => `/d${p.slice(2).replaceAll("\\", "/")}`]) yield ["路径换了写法", change(good, path, (x) => (x[k] = f(v))), true];
      if (k === "path" && v.startsWith("D:")) yield ["路径写错", change(good, path, (x) => (x[k] = `${v}x`)), false];
      if (!["title", "name", "rest_of", "top", "columns", "measure", "could_go"].includes(k)) yield ["少一个字段", change(good, path, (x) => delete x[k]), null];
      if (["title", "name"].includes(k)) yield ["少一个字段", change(good, path, (x) => delete x[k]), null];
    }
  }
  const [panel] = good.panels;
  yield ["整个又包一层", { arguments: good }, true];
  yield ["整个又包一层", { design_chart: JSON.stringify(good) }, true];
  if (good.panels.length === 1) {
    const { panels: _, ...rest } = good;
    for (const k of Object.keys(panel)) if (k !== "title") yield ["放在了外面一层", { ...rest, [k]: panel[k], panels: [Object.fromEntries(Object.entries(panel).filter(([x]) => x !== k))] }, true], yield ["放在了外面一层", { ...rest, [k]: typeof panel[k] === "string" ? panel[k] : JSON.stringify(panel[k]), panels: [Object.fromEntries(Object.entries(panel).filter(([x]) => x !== k))] }, true];
    yield ["少写了 panels 这一层", { ...rest, ...panel }, true];
    if (panel.data.length === 1) {
      const { data, ...p } = panel;
      yield ["来源写在图上", { ...rest, panels: [{ ...p, ...data[0] }] }, true];
      yield ["data 不是列表", { ...rest, panels: [{ ...p, data: data[0] }] }, true];
    }
  }
  yield ["标题里有编的数", { ...good, title: "能腾出 987 GB" }, true];
  yield ["强调了没有的一行", { ...good, panels: good.panels.map((p) => ({ ...p, highlight: ["没有这一行"], notes: [{ at: "也没有", text: "看这里" }] })) }, true];
}

const score = new Map();
const tally = (kind, well) => {
  const s = score.get(kind) ?? { all: 0, well: 0 };
  s.all++;
  if (well) s.well++;
  score.set(kind, s);
};
/** 画出来的每一行，都是好的那次里有的，数也一样；少了几行的，图上写明了。 */
const part = (got, want) => got.every((p) => want.some((q) => p.rows.every(([who, n]) => /其余|没有分进去|剩下|还空着/.test(who) || q.rows.some(([w, m]) => w === who && Math.abs(m - n) <= 1))));

for (const [name, good] of Object.entries(GOOD)) {
  test(`变形：${name}`, async () => {
    const { chart: fine } = await draw(good);
    const want = numbers(fine);
    const wrong = [];
    for (const [kind, args, same] of bent(good)) await look(kind, args, same).catch((e) => wrong.push(`【${kind}】${e.message}`));
    assert.equal(wrong.length, 0, `${wrong.length} 处不对：\n${wrong.slice(0, 12).join("\n\n")}`);
    async function look(kind, args, same) {
      const what = `${kind}：${JSON.stringify(args).slice(0, 700)}`;
      let r = null;
      try {
        r = await draw(args);
      } catch (e) {
        assert.ok(e.message && !/undefined|\[object|Cannot read/.test(e.message), `${what}\n说的是：${e.message}`);
        // 改好的调用照着能画
        if (e.call) await assert.doesNotReject(draw(e.call), `${what}\n说的是：${e.message}\n给的是：${JSON.stringify(e.call)}`);
        assert.notEqual(same, true, `该一次画成：${what}\n却说：${e.message}`);
        tally(kind, false);
        return;
      }
      const got = numbers(r.chart);
      assert.ok(sound(r.chart), what);
      // 叫着原来的名字，就得是原来的数
      const named = (c) => c.panels.flatMap((p) => p.rows.filter((r) => r.named).map((r) => [r.name, Math.round(r.value)]));
      const right = new Map(named(fine));
      for (const [who, n] of named(r.chart)) if (right.has(who)) assert.equal(Math.abs(n), Math.abs(right.get(who)), `「${who}」的数不对：${what}`);
      if (same) assert.deepEqual(got, want, `${what}\n${JSON.stringify(r.notes)}`);
      else if (same === false && JSON.stringify(got) !== JSON.stringify(want)) {
        // 少画了的，一定说了
        assert.ok(r.missing.length || r.chart.panels.some((p) => p.skipped) || r.notes.rows_left_out, `少画了却没有说：${what}`);
        if (kind !== "路径写错") assert.ok(part(got, want), `${what}\n画成了：${JSON.stringify(got)}\n该是：${JSON.stringify(want)}`);
      }
      tally(kind, true);
    }
  });
}

test("一次成功率", () => {
  const rows = [...score].map(([k, s]) => `${k}：${s.well} / ${s.all}`);
  const all = [...score.values()].reduce((n, s) => [n[0] + s.well, n[1] + s.all], [0, 0]);
  console.log(`一次画成 ${all[0]} / ${all[1]}（${Math.round((100 * all[0]) / all[1])}%）\n  ${rows.join("\n  ")}`);
  assert.ok(all[0] / all[1] > 0.8);
});

test("整个盘的那一行，怎样写都不会变成能清理的", async () => {
  for (const row of [{ from: "total", minus: true }, { from: "total", path: "D:\\", could_go: true, name: "用掉的" }, { name: "其余空间", minus: true }, { from: "total", path: "d:/", minus: "true" }, { name: "可用" }]) {
    const { chart } = await draw(one({ mark: "capacity", data: [{ from: "cleanup", capacity: true }, row] }));
    const [p] = chart.panels;
    assert.deepEqual(linesOfPanel(p).map((l) => [l.name, l.value]), [["其余用掉的", "586 GB"], ["认得出、能清理的", "34.0 GB"], ["还空着的", "380 GB"]], JSON.stringify(row));
  }
  // 说不清是什么的一行，写明没有画，不悄悄并掉
  const { chart, notes } = await draw(one({ mark: "drive", data: [{ from: "cleanup" }, { name: "游戏" }] }));
  assert.deepEqual([chart.panels[0].skipped, notes.rows_left_out.length], [["游戏"], 1]);
});

/** 别的工具：按真的程序的参数格式变形，结果只许一样或者照实退回。 */
const OTHERS = {
  list_children: { scan_id: "s1", path: `${D}\\runs`, limit: 5 },
  describe: { scan_id: "s1", path: `${D}\\envs`, top: 3 },
  find: { scan_id: "s1", query: "*.ckpt", limit: 20 },
  cleanup_candidates: { scan_id: "s1", limit: 10 },
  stage_for_deletion: { scan_id: "s1", paths: [`${D}\\envs`] },
  scan: { paths: ["D:\\"] },
  show: { path: `${D}\\runs`, highlight: [`${D}\\envs`], visual: "flame", depth: 4 },
};
test("别的工具：同样的意思读成同样的参数，拿不准的不猜", () => {
  const fits = (name, args) => mend(SCHEMAS[name], args);
  for (const [name, good] of Object.entries(OTHERS)) {
    const same = (args, why) => {
      const m = fits(name, args);
      assert.deepEqual([m.args, m.odd], [good, []], `${name}，${why}：${JSON.stringify(args)}`);
    };
    same(good, "好的");
    assert.deepEqual(notes(fits(name, good)), []);
    same({ arguments: good }, "包一层");
    same(JSON.stringify(good), "写成文字");
    same({ ...good, legend: "x", color: "red", unit: null }, "多几个不相干的");
    for (const [k, v] of Object.entries(good)) {
      if (typeof v === "number") same({ ...good, [k]: String(v) }, "数字写成文字");
      if (typeof v === "string") same({ ...good, [k]: [v] }, "一个写成列表");
      if (Array.isArray(v)) same({ ...good, [k]: v[0] }, "列表写成一个"), same({ ...good, [k]: JSON.stringify(v) }, "列表写成文字");
      const camel = k.replace(/_(\w)/g, (_, c) => c.toUpperCase());
      if (camel !== k) same(Object.fromEntries(Object.entries(good).map(([a, b]) => [a === k ? camel : a, b])), "驼峰");
    }
    // 可能改变意思的，一定说出来，由调用的人决定
    for (const extra of [{ except: ["C:\\x"] }, { min_size: "1gb" }, { recursive_only: "yes" }]) assert.equal(fits(name, { ...good, ...extra }).odd.length, 1, `${name} ${JSON.stringify(extra)}`);
  }
  function notes(m) {
    return [...m.ignored, ...m.read];
  }
});

test("参数不是干净的 JSON：代码框、多一个逗号、又包一层文字", () => {
  const good = { scan_id: "s1", path: "C:\\a" };
  const text = JSON.stringify(good);
  for (const raw of [text, `\`\`\`json\n${text}\n\`\`\``, text.replace("}", ",}"), JSON.stringify(text), `Here: ${text}`]) assert.deepEqual(parseArgs(raw).args, good, raw);
  assert.ok(parseArgs("no idea").bad);
});

test("找不到的路径：只有一个对得上就用它；名字只是像的不替它猜，给出能照抄的", async () => {
  // 一个小小的盘：用户的文件夹写成 ~
  const TREE = { "C:\\": [["Users", "dir"], ["Windows", "dir"]], "C:\\Users": [["~", "dir", "~"], ["Public", "dir"], ["notes", "file"]], "~": [["Documents", "dir"], ["Downloads", "dir"]], "~\\Documents": [["论文.docx", "file"]] };
  const ask = async (name, { path }) => {
    if (name === "list_scans") return { scans: [{ scan_id: "s1", roots: ["C:\\"] }] };
    if (name === "describe") return { path: "C:\\" };
    if (!TREE[path]) throw new Error(`${path} is not in scan s1`);
    return { folder: { path }, items: TREE[path].map(([n, kind, own]) => ({ name: n, kind, path: own ?? (path === "~" ? `~\\${n}` : `${path.replace(/\\$/, "")}\\${n}`) })) };
  };
  for (const p of ["c:/users/public/", '"C:\\USERS\\Public"', "/c/Users/Public", "C:\\\\Users\\\\public", "file:///C:/Users/Public", "/mnt/c/Users/public"]) assert.deepEqual((await lookFor(p, ask)).path, "C:\\Users\\Public", p);
  for (const p of ["%USERPROFILE%\\documents", "$HOME/Documents", "~/documents/"]) assert.deepEqual((await lookFor(p, ask)).path, "~\\Documents", p);
  assert.deepEqual(await lookFor("C:\\Users\\Notes", ask), { path: "C:\\Users\\notes", kind: "file" });
  const gone = await lookFor("C:\\Users\\publik\\Desktop", ask);
  assert.deepEqual([gone.path, gone.nearest, gone.there.map((x) => x.path)], [undefined, "C:\\Users", ["~", "C:\\Users\\Public"]]);
  assert.match(gone.words, /There is no "C:\\\\Users\\\\publik\\\\Desktop"/);
  assert.match(gone.there[0].is, /its path is ~/);
  // 别的系统：大小写算两个名字，反斜杠是名字里的字
  assert.equal(usual("/home/Lenny/a\\b/", false), "/home/Lenny/a\\b");
});

test("编号失效：同一个地方只有一个开着的就换过去，不是同一处的不换", () => {
  const open = [{ scan_id: "s7", roots: ["C:\\"] }, { scan_id: "s8", roots: ["D:\\"] }];
  const said = [{ role: "tool", ok: true, text: JSON.stringify({ scan_id: "s1", roots: ["c:/"] }) }];
  assert.equal(instead("s1", {}, said, open).now, "s7");
  assert.equal(instead("s1", { path: "D:\\x" }, [], open).now, "s8"); // 只知道要看的地方
  assert.equal(instead("C:\\", {}, [], open).now, "s7"); // 把位置写在了编号里
  assert.equal(instead("s1", {}, [{ role: "user", view: { scan_id: "s1", folder: "E:\\y" } }], open).now, null);
  assert.equal(instead("s1", {}, [], open).now, null); // 两个都有可能
  assert.equal(instead("s1", {}, [], open.slice(0, 1)).now, "s7");
  assert.equal(instead("s1", {}, said, [...open, { scan_id: "s9", roots: ["C:\\"] }]).now, null);
  assert.deepEqual(instead("s1", {}, said, [open[1]]).open, [open[1]]);
});

test("按格式重问用的格式：每家都收的那种写法，写得出每一种好的调用", () => {
  const s = strictSchema("s1");
  const walk = (x) => {
    if (!x || typeof x !== "object") return;
    if (x.type === "object") assert.deepEqual([x.additionalProperties, x.required], [false, Object.keys(x.properties)]);
    assert.ok(!("oneOf" in x || "nullable" in x || "minimum" in x || (x.anyOf && (x.type || x.properties))), JSON.stringify(x).slice(0, 200));
    Object.values(x).forEach(walk);
  };
  walk(s);
  const holds = (v, x) => (x.anyOf ? x.anyOf.some((y) => holds(v, y)) : [x.type].flat().some((t) => (t === "null" ? v === null : t === "array" ? Array.isArray(v) && v.every((y) => holds(y, x.items)) : t === "object" ? v && typeof v === "object" && Object.keys(x.properties).every((k) => holds(v[k] ?? null, x.properties[k])) && Object.keys(v).every((k) => k in x.properties) : typeof v === t && (!x.enum || x.enum.includes(v)))));
  for (const [name, good] of Object.entries(GOOD)) {
    const { top: _, ...panel } = good.panels[0];
    assert.ok(holds({ ...good, panels: [panel] }, s), name);
  }
});

test("写成文字的 JSON 是坏的：不猜，直说坏在哪，不说成「没有 panels」", async () => {
  const good = JSON.stringify([{ mark: "strip", data: [{ from: "total", name: "模型", path: `${D}\\models` }] }, { mark: "histogram", data: [{ from: "ages" }] }]);
  assert.ok(sound((await draw({ scan_id: "s1", title: "都是什么", panels: good })).chart)); // 好的照画
  for (const [panels, why] of [
    [`[{"from":"total","path":"x"}],"mark":"strip"},{"mark":"bars"}]`, /a field in a list|too many/], // 少了开头的一层
    [good.slice(0, -2), /brackets are not closed/], // 写到一半断了
  ]) {
    const e = await draw({ scan_id: "s1", title: "都是什么", panels }).then(() => null, (x) => x);
    assert.match(e?.message ?? "画出来了", /panels is a text that is no valid JSON/);
    assert.match(e.message, why);
    assert.doesNotMatch(e.message, /1 to 4 panels/);
  }
});

const samples = process.env.SK_MISCALLS;
test("真实的错误调用（只在本机）", { skip: !samples && "没有给 SK_MISCALLS" }, async () => {
  let [well, all] = [0, 0];
  for (const f of readdirSync(samples).filter((x) => x.endsWith(".json"))) {
    const kept = JSON.parse(readFileSync(join(samples, f), "utf8"));
    for (const c of kept.calls ?? [kept["调用"]].filter(Boolean)) {
      all++;
      if (c.name !== "design_chart") {
        if (SCHEMAS[c.name] && !mend(SCHEMAS[c.name], c.args).odd.length) well++;
        continue;
      }
      // 位置和编号换成造的盘上的：只看写法。造的盘上没有那些文件，画不出东西不算写错
      const args = JSON.parse(JSON.stringify(c.args).replaceAll(/"(?:[A-Z]:|~)\\\\(?:[^"]*)"/g, JSON.stringify(D).replaceAll("$", "$$$$")).replace(/"scan_id":"[^"]*"/, '"scan_id":"s1"'));
      const said = await draw(args).then((r) => (sound(r.chart) ? "" : "画坏了"), (e) => (/not enough in it|nothing in the data|nothing was changed/.test(e.message) ? "" : e.message));
      if (!said) well++;
      else console.log(`  没有一次画成：${f}：${said.slice(0, 160)}`);
    }
  }
  console.log(`真实的错误调用，一次读对 ${well} / ${all}`);
});
