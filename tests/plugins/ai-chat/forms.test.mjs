// 设计图的各种画法（core/forms.js、design.js、claims.js）：数字和盘对得上，画得出来，说错的标题认得出。
//   node --test tests/plugins/ai-chat/forms.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import * as disk from "./disk.mjs";
import { MIXED } from "./mixed.mjs";

const core = (f) => import(`../../../plugins/spaceknife.ai-chat/web/core/${f}`);
globalThis.sk = { tools: {} };
const { design, designText, designToModel, sound, tells, trueOf } = await core("design.js");
const { untrue, withoutTrueHalves } = await core("claims.js");
const { calculate } = await core("calc.js");
const { MARKS } = await core("reading.js");

const GB = 2 ** 30;
const D = disk.HOME;
const use = (d) => (globalThis.sk = { tools: { call: async (name, a) => structuredClone(await d.tools[name].run(a)) } });
const draw = async (panel, d = disk, more = {}) => {
  use(d);
  const [missing, notes] = [[], {}];
  const c = await design({ scan_id: more.scan_id ?? "s1", title: more.title ?? "看看", panels: [panel].flat() }, { now: disk.NOW, missing, notes });
  assert.ok(sound(c) && designText(c) && JSON.parse(designToModel(c)), panel.mark);
  return Object.assign(c.panels[0], { chart: c, notes, missing });
};
const sum = (l, k = "value") => l.reduce((n, r) => n + r[k], 0);
const size = (path, d = disk) => d.tools.describe.run({ path }).size_on_disk;

test("每个盘：用掉的和空着的，和程序说的一样；不用写数据，标出一个也行", async () => {
  const p = await draw({ mark: "drives", highlight: ["W:"] }, MIXED.工作盘, { scan_id: "scan-now" });
  const drives = MIXED.工作盘.tools.list_drives.run().drives;
  assert.deepEqual(p.rows.map((r) => [r.drive, r.value, r.free, r.total]), drives.slice().sort((a, b) => b.total - a.total).map((d) => [d.path, d.total - d.free, d.free, d.total]));
  assert.deepEqual(p.rows.filter((r) => r.on).map((r) => r.drive), ["W:\\"]);
  assert.match(designToModel(p.chart), /38\.0 GB free/);
});

test("火焰图、火焰-极坐标图：一层在另一层里面，挨着的不重叠，大小和扫描一样；太小的不画，查的次数有数", async () => {
  for (const mark of ["flame", "polar"]) {
    for (const [d, scan_id] of [[disk, "s1"], [MIXED.系统盘, "scan-now"]]) {
      const p = await draw({ mark, data: [{ from: "children" }], levels: 4 }, d, { scan_id });
      const [root, ...rows] = p.rows;
      assert.deepEqual([root.level, root.from, root.value], [0, 0, p.total]);
      for (const r of rows) {
        assert.equal(r.value, size(r.path, d), r.path);
        const around = p.rows.filter((x) => x.level === r.level - 1).find((x) => r.from >= x.from - 1e-9 && r.from + r.value / p.total <= x.from + x.value / p.total + 1e-9);
        assert.ok(around && r.path.startsWith(around.path), `${r.path} 在 ${around?.path} 上面`);
      }
      for (const level of new Set(rows.map((r) => r.level))) {
        const l = rows.filter((r) => r.level === level).sort((a, b) => a.from - b.from);
        l.forEach((r, i) => i && assert.ok(r.from >= l[i - 1].from + l[i - 1].value / p.total - 1e-9));
      }
      assert.ok(rows.every((r) => r.value >= 0.012 * p.total) && Math.max(...rows.map((r) => r.level)) <= 4);
    }
  }
  await assert.rejects(draw({ mark: "flame", data: [{ from: "months" }] }), /levels below one folder/);
});

test("分段的柱子：每行切开的几段加起来就是那一行，类别、新旧、同名文件夹都行，分组也行", async () => {
  for (const panel of [{ columns: "kinds" }, { columns: "ages" }, {}]) {
    const p = await draw({ mark: "stack", data: [{ from: "children" }], ...panel });
    assert.equal(p.mark, "stack");
    for (const r of p.rows) assert.ok(Math.abs(sum(r.cells.map((value) => ({ value }))) - r.value) < 1, r.name);
  }
  const p = await draw({ mark: "stack", data: [{ from: "total", name: "训练", paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", path: `${D}\\models` }], columns: "ages" });
  for (const r of p.rows) assert.ok(Math.abs(sum(r.cells.map((value) => ({ value }))) - r.value) < 1, r.name);
  // 两种都有人叫 stacked bar：没写 columns 是一个整体切几段
  assert.equal((await draw({ mark: "stacked_bar", data: [{ from: "children" }] })).mark, "strip");
  assert.equal((await draw({ mark: "stacked_bar", data: [{ from: "children" }], columns: "kinds" })).mark, "stack");
});

test("累计：最大的在前，加上其余正好是全部；里外重复的不画", async () => {
  const p = await draw({ mark: "pareto", data: [{ from: "files" }], sort: "name" });
  p.rows.forEach((r, i) => i && assert.ok(r.value <= p.rows[i - 1].value));
  assert.equal(sum(p.rows) + (p.rest?.value ?? 0), p.total);
  await assert.rejects(draw({ mark: "pareto", data: [{ from: "total", path: `${D}\\runs` }, { from: "total", path: `${D}\\runs\\exp1` }] }), /would count twice/);
});

test("以前和现在：两个数和两次扫描各自一样；没有以前的扫描就说清楚", async () => {
  const d = MIXED.系统盘;
  const p = await draw({ mark: "before_after", data: [{ from: "changes", older_scan_id: "scan-then" }] }, d, { scan_id: "scan-now" });
  const at = (scan_id, name) => d.tools.list_children.run({ scan_id, limit: 500 }).items.find((x) => x.name === name)?.size_on_disk ?? 0;
  for (const r of p.rows) assert.deepEqual([r.was, r.now, r.value], [at("scan-then", r.name), at("scan-now", r.name), at("scan-now", r.name) - at("scan-then", r.name)], r.name);
  assert.ok(p.rows.some((r) => r.value < 0) && p.rows.some((r) => r.value > 0));
  await assert.rejects(draw({ mark: "before_after", data: [{ from: "children" }] }), /shows two times/);
});

test("有增有减：算出来是负的也画，两边分开，不和量出来的混成合计；一样多的说没有可画的", async () => {
  const p = await draw({ mark: "bars", data: [{ from: "calc", name: "少了", formula: `size('${D}\\envs') - size('${D}\\runs')` }, { from: "calc", name: "多了", formula: `size('${D}\\runs') - size('${D}\\envs')` }] });
  const more = size(`${D}\\runs`) - size(`${D}\\envs`);
  assert.deepEqual([p.measure, p.total, p.rows.map((r) => r.value).sort((a, b) => a - b)], ["change", undefined, [-more, more]]);
  assert.match(designText(p.chart), /−92\.2 GB[^]*\+92\.2 GB|\+92\.2 GB[^]*−92\.2 GB/);
  await assert.rejects(draw({ mark: "bars", data: [{ from: "calc", name: "没变", formula: `size('${D}\\envs') - size('${D}\\envs')` }] }), /nothing to show/);
});

test("瀑布图的步子可以是算出来的：两次扫描的差一步一步走到现在，没说到的自己补一步；这次没有了的按 0 算", async () => {
  const d = MIXED.系统盘;
  const U = "C:\\Users\\lenny";
  const grew = (path) => `size('${path}') - size('scan-then::${path}')`;
  const steps = [["四周前", "size('scan-then::C:\\')"], ["删了旧系统", grew("C:\\Windows.old")], ["工程", grew(`${U}\\code`)], ["照片", grew(`${U}\\Pictures`)], ["现在", "size('C:\\')"]];
  const p = await draw({ mark: "waterfall", data: steps.map(([name, formula]) => ({ from: "calc", name, formula })) }, d, { scan_id: "scan-now" });
  const at = (scan_id, path) => d.tools.describe.run({ scan_id, path }).size_on_disk;
  assert.deepEqual(p.rows.map((r) => [r.name, !!r.stand]), [["四周前", true], ["删了旧系统", false], ["工程", false], ["照片", false], ["其余的变化", false], ["现在", true]]);
  assert.equal(p.rows[1].value, -22 * GB);
  assert.ok(Math.abs(p.rows.at(-2).end - at("scan-now", "C:\\")) < 2 && p.rows.at(-1).end === at("scan-now", "C:\\") && p.rows[0].end === at("scan-then", "C:\\"));
  assert.deepEqual([p.rows[3].value, p.missing, p.chart.panels[0].skipped], [0, [], undefined]);
  // 没写到哪里为止：自己算出最后剩多少
  const q = await draw({ mark: "waterfall", data: [{ from: "calc", name: "现在", formula: `size('${D}')` }, { from: "calc", name: "少一个", formula: `-size('${D}\\envs')` }] });
  assert.equal(q.rows.at(-1).value, size(D) - size(`${D}\\envs`));
  await assert.rejects(draw({ mark: "waterfall", data: [{ from: "calc", name: "现在", formula: `size('${D}')` }] }), /needs steps/);
  // 哪边都没有的，还是说没有
  const r = JSON.parse((await (use(d), calculate({ scan_id: "scan-now", formulas: [`x = ${grew("C:\\没有这个")}`] }))).text).results[0];
  assert.match(r.error, /There is no/);
});

test("分段条里只有一项是算出来的：放在一起比，不拆成孤零零的一根", async () => {
  const p = await draw({ mark: "strip", data: [{ from: "total", path: `${D}\\runs` }, { from: "total", path: `${D}\\envs` }, { from: "calc", name: "模型的一半", formula: `size('${D}\\models') / 2` }] });
  assert.deepEqual([p.chart.panels.length, p.mark, p.rows.length], [1, "bars", 3]);
});

test("瀑布图：变化比总数小得多时从接近的地方画起，写明；变化大的照旧从零开始", async () => {
  const small = await draw({ mark: "waterfall", data: [{ from: "changes", older_scan_id: "scan-then" }] }, MIXED.工作盘, { scan_id: "scan-now" });
  assert.ok(small.base > 0 && small.rows.every((r) => Math.min(...(r.stand ? [r.end] : [r.from, r.end])) >= small.base));
  assert.match(designText(small.chart), /不是从零/);
  const large = await draw({ mark: "waterfall", data: [{ from: "total" }, { from: "cleanup" }] });
  assert.equal(large.base, undefined);
});

test("颜色：按类别的和 describe 说的一样，按新旧的分档和主图一样；写了不认得的颜色照样画，说一声", async () => {
  let p = await draw({ mark: "bars", data: [{ from: "files" }], color: "ages" });
  const band = (path) => [1, 7, 30, 365].filter((d) => Date.now() / 1000 - Date.parse(disk.tools.describe.run({ path }).modified) / 1000 > d * 86400).length;
  for (const r of p.rows) assert.equal(r.age, band(r.path), r.path);
  p = await draw({ mark: "pareto", data: [{ from: "children" }], color: "kinds" });
  for (const r of p.rows) assert.equal(r.kind, disk.tools.describe.run({ path: r.path }).by_class?.[0].class ?? disk.tools.describe.run({ path: r.path }).class);
  p = await draw({ mark: "bars", data: [{ from: "children" }], color: "red" });
  assert.equal(p.color, undefined);
  assert.match(JSON.stringify(p.notes), /a colour says kinds or ages/);
});

test("散点：文件夹也能画，点的大小是里面有多少文件", async () => {
  const p = await draw({ mark: "scatter", data: [{ from: "children" }] });
  assert.equal(p.sized, true);
  for (const r of p.rows.filter((x) => x.files !== undefined)) assert.equal(r.files, disk.tools.describe.run({ path: r.path }).files);
});

test("没写怎么排的，从大到小；名字本身有先后的（年份）不动；写了就听它的", async () => {
  const data = ["envs", "models", "runs"].map((n) => ({ from: "total", path: `${D}\\${n}` }));
  assert.deepEqual((await draw({ mark: "bars", data })).rows.map((r) => r.name), ["models", "runs", "envs"]);
  assert.deepEqual((await draw({ mark: "bars", data, sort: "as_given" })).rows.map((r) => r.name), ["envs", "models", "runs"]);
  const years = [2019, 2021, 2024].map((y) => ({ from: "total", path: `D:\\photos\\${y}`, name: `${y} 年` }));
  assert.deepEqual((await draw({ mark: "bars", data: years }, MIXED.资料盘, { scan_id: "scan-now" })).rows.map((r) => r.name), ["2019 年", "2021 年", "2024 年"]);
});

test("标题说谁最大、最少，和图上对不上的认得出，说得出是谁；对的、说不准的不管", async () => {
  use(MIXED.资料盘);
  const p = await draw({ mark: "drives" }, MIXED.资料盘, { scan_id: "scan-now" });
  for (const right of ["C 盘最紧", "C 盘剩得最少", "D 盘最大", "D 盘剩得最多", "W 盘和 C 盘谁最紧", "三个盘用了多少", "最紧的是哪个盘", "C 盘用得最少"]) assert.equal(untrue(right, p), null, right);
  assert.deepEqual([untrue("W 盘剩得最少", p)].map((x) => [x.name.slice(0, 2), x.best.slice(0, 2), x.value, x.other]), [["W:", "C:", 142 * GB, 38 * GB]]);
  assert.ok(untrue("The least free is W:", p));
  const b = await draw({ mark: "bars", data: [{ from: "children" }] });
  assert.equal(untrue("models 占得最多", b), null);
  assert.equal(untrue("runs 占得最多", b).best, "models");
  assert.equal(untrue("models 里最大的文件", b), null); // 说的是它里面的文件
  assert.equal(untrue("runs 里最大的几个", b), null);
  // 大半：几个最大的加起来过半就是真的
  assert.equal(withoutTrueHalves("几个文件就占了大半", [b]), "几个文件就占了");
  assert.equal((await draw({ mark: "pareto", data: [{ from: "files" }] }, disk, { title: "几个文件就占了大半" })).chart.title, "几个文件就占了大半");
  // 约数：图上有对得上的个数才算数
  const many = [{ mark: "bars", measure: "files", data: [{ from: "total", path: `${D}\\runs` }, { from: "total", path: `${D}\\models` }] }];
  assert.equal((await draw(many, disk, { title: "几十个检查点" })).chart.title, "几十个检查点");
  assert.notEqual((await draw(many, disk, { title: "几百个检查点" })).chart.title, "几百个检查点");
  // 图上带着这句话，给用户看
  const c = (await draw({ mark: "drives" }, MIXED.资料盘, { scan_id: "scan-now", title: "W 盘剩得最少" })).chart;
  assert.match(designText(c), /标题里说「W:\\ 工作」最少，图上不是：它 142 GB，「C:\\ 系统」38\.0 GB/);
});

test("算式写成人话：两次扫描的写明是哪天的；长的一句带过，全文留着", async () => {
  use(MIXED.系统盘);
  const U = "C:\\Users\\lenny";
  const r = await calculate({ scan_id: "scan-now", formulas: [`差 = size('${U}\\code') - size('scan-then::${U}\\code')`, `一起 = size('${U}\\code') + size('${U}\\Pictures')`] });
  assert.match(r.calc[0].how, /^现在的 code − 11月30日的 code$/);
  // （同一次里有以前的扫描，另一条也写明是现在的）
  assert.match(r.calc[1].how, /^现在的 code \+ 现在的 Pictures$/);
  assert.equal((await calculate({ scan_id: "scan-now", formulas: [`一起 = size('${U}\\code') + size('${U}\\Pictures')`] })).calc[0].how, "code + Pictures");
  const p = await draw({ mark: "bars", data: [{ from: "calc", name: "很多处", formula: ["code", "Pictures", "Videos", "Downloads", "Documents", "Desktop"].map((n) => `size('${U}\\${n}') * 0.5`).join(" + "), why: "大约一半" }] }, MIXED.系统盘, { scan_id: "scan-now" });
  assert.equal(trueOf(p.rows[0]), "凭 12 个数估的：大约一半");
  assert.match(p.rows[0].made, /code × 0\.5.*Desktop × 0\.5/);
});

test("每一种画法说明里都讲了：回答什么、什么时候会误导；程序认得的和说明里的一样多", async () => {
  const { designTool } = await core("reading.js");
  const { mark } = designTool.input_schema.properties.panels.items.properties;
  assert.deepEqual(mark.enum, MARKS);
  for (const m of MARKS) assert.match(mark.description, new RegExp(`(?:^|\\. )${m}: .{40,}`), m);
  // 不设指标、不排顺序
  const { systemPrompt } = await core("prompt.js");
  const { howTo } = await core("open.js");
  for (const text of [mark.description, howTo("分析一下"), systemPrompt({ tools: ["chart", "design_chart"], charts: "eager" })]) assert.doesNotMatch(text, /at least \w+ (?:forms?|kinds?|charts?|different)|must (?:use|be a)|first chart|no more than \w+ (?:bars|trees?)|(?:use|draw) each/i, text.slice(0, 60));
});

test("有的在别的里面、会算两遍：说得出是哪两个", async () => {
  await assert.rejects(draw({ mark: "strip", data: [{ from: "total", name: "训练", paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", name: "第一轮", path: `${D}\\runs\\exp1` }] }), (e) => /count twice: "D:\\\\ml\\\\runs\\\\exp1" in "第一轮" is inside "D:\\\\ml\\\\runs" in "训练"/.test(e.message) || assert.fail(e.message));
});

test("几个文件夹各自的变化能放在一张图里：加起来对得上，套在里面的不算两遍", async () => {
  const d = MIXED.工作盘;
  const data = ["runs", "cache", "models", "docker", "datasets"].map((n) => ({ from: "changes", path: `W:\\${n}`, older_scan_id: "scan-then" }));
  const at = (scan_id, n) => d.tools.describe.run({ scan_id, path: `W:\\${n}` }).size_on_disk;
  const grew = ["runs", "cache", "models", "docker", "datasets"].reduce((n, x) => n + at("scan-now", x) - at("scan-then", x), 0);
  for (const mark of ["bars", "before_after", "waterfall"]) {
    const p = await draw({ mark, data }, d, { scan_id: "scan-now" });
    assert.deepEqual([p.mark, p.chart.panels.length, p.from.length], [mark, 1, 5]);
    assert.ok(Math.abs(p.rows.filter((r) => !r.stand).reduce((n, r) => n + r.value, 0) - grew) < 2, mark);
    assert.ok(p.rows.some((r) => r.name === "runs\\first-try" && r.value === -48 * GB), mark);
  }
  await assert.rejects(draw({ mark: "bars", data: [{ from: "changes", older_scan_id: "scan-then" }, data[0]] }, d, { scan_id: "scan-now" }), /lies inside another of these folders/);
});
