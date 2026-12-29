// 设计图的各种画法（core/forms.js、design.js、claims.js）：数字和盘对得上，画得出来，说错的标题认得出。
//   node --test tests/plugins/ai-chat/forms.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import * as disk from "./disk.mjs";
import { D as ROOT, filesDisk, minus, plus, randomly, worth } from "./files.mjs";
import { MIXED } from "./mixed.mjs";
import { surveying } from "./survey.mjs";

const core = (f) => import(`../../../plugins/spaceknife.ai-chat/web/core/${f}`);
globalThis.sk = { tools: {} };
const { cutOf, design, designText, designToModel, sound, tells, trueOf } = await core("design.js");
const { untrue, withoutTrueCounts, withoutTrueHalves } = await core("claims.js");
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

test("最后一步写的是「之后还剩多少」：就是终点，不画成「+0」（真的模型十次里有三次这样写）；本来就在里面的不算一步", async () => {
  const [envs, sets] = ["envs", "datasets"].map((x) => `size('${D}\\${x}')`);
  const step = (name, formula) => ({ from: "calc", name, formula });
  const start = { from: "total", name: "现在" };
  const rows = async (...data) => (await draw({ mark: "waterfall", data })).rows.map((r) => [r.name, Math.round(r.value / GB), !!r.stand]);
  const left = Math.round((size(D) - size(`${D}\\envs`) - size(`${D}\\datasets`)) / GB);
  const [e, s] = ["envs", "datasets"].map((x) => Math.round(size(`${D}\\${x}`) / GB));
  assert.deepEqual(await rows(start, step("环境", `-${envs}`), step("数据", `-${sets}`), step("之后还剩", `size('${D}') - ${envs} - ${sets}`)), [["现在", Math.round(size(D) / GB), true], ["环境", -e, false], ["数据", -s, false], ["之后还剩", left, true]]);
  // 从空闲开始往上加，终点不到起点的两倍也认得
  const free = 380;
  assert.deepEqual(await rows(step("现在空着", "free('D:')"), step("环境", envs), step("数据", sets), step("之后空着", `free('D:') + ${envs} + ${sets}`)), [["现在空着", free, true], ["环境", e, false], ["数据", s, false], ["之后空着", Math.round(free + (size(`${D}\\envs`) + size(`${D}\\datasets`)) / GB), true]]);
  // 又加一遍已经在里面的：不画一步 +0，告诉模型
  const p = await draw({ mark: "waterfall", data: [start, step("数据", `-${sets}`), step("环境", envs)] });
  assert.deepEqual(p.rows.map((r) => r.name), ["现在", "数据", "最后"]);
  assert.match(JSON.stringify(p.notes), /环境: left out, all of it is in the amount already/);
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
  assert.equal(trueOf(p.rows[0]), "凭 code、Pictures 等 12 处估的：大约一半");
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

test("变化追到底：在哪个文件夹里变的就写哪个；一增一减都看得见，整个来了、没了的是一行；加起来还是总数", async () => {
  for (const [name, some] of [["系统盘", [["Windows.old", -22], ["Users\\lenny\\AppData\\Local\\Temp", 7.4]]], ["工作盘", [["runs\\first-try", -48], ["runs\\final", 40.9]]], ["资料盘", [["games\\Lost Coast", -63], ["video-projects\\clip-5", 38]]]]) {
    const d = MIXED[name];
    const data = [{ from: "where_changed", older_scan_id: "scan-then" }];
    const p = await draw({ mark: "bars", data }, d, { scan_id: "scan-now" });
    const at = (scan_id, path) => { try { return d.tools.describe.run({ scan_id, path }).size_on_disk; } catch { return 0; } };
    for (const r of p.rows) assert.deepEqual([r.was, r.now], [at("scan-then", `${d.HOME}${r.name}`), at("scan-now", `${d.HOME}${r.name}`)], r.name);
    for (const [path, gb] of some) assert.ok(p.rows.some((r) => r.name === path && Math.abs(r.value / GB - gb) < 0.06), `${name}：${path}；有 ${p.rows.map((r) => r.name)}`);
    assert.ok(Math.abs(sum(p.rows) + (p.rest?.value ?? 0) - (at("scan-now", d.HOME) - at("scan-then", d.HOME))) < 3, name);
    // 哪一行也不在另一行里面
    for (const a of p.rows) for (const b of p.rows) assert.ok(a === b || !a.name.startsWith(`${b.name}\\`), `${a.name} 在 ${b.name} 里`);
    assert.ok(tells(p.chart));
    for (const mark of ["before_after", "waterfall"]) assert.equal((await draw({ mark, data }, d, { scan_id: "scan-now" })).mark, mark);
  }
});

test("算式里的函数也写成人话：没有一个英文的函数名露出来", async () => {
  use(MIXED.工作盘);
  const said = async (formula) => (await calculate({ scan_id: "scan-now", formulas: [`x = ${formula}`] })).calc[0].how;
  assert.equal(await said("free('W:')"), "W: 的剩余空间");
  assert.equal(await said("free('W:') + cleanup('W:\\')"), "W: 的剩余空间 + W: 里能清理的");
  assert.equal(await said("share(size('W:\\runs'), size('W:\\'))"), "runs 占 W: 的比例");
  for (const f of ["free('W:')", "used('W:')", "capacity('W:')", "cleanup('W:\\')", "files('W:\\runs')", "days('W:\\runs')", "share('W:\\runs', 'W:\\')", "growth('W:\\runs', 'scan-then::W:\\runs')", "avg('W:\\runs', 'W:\\envs')", "min('W:\\runs', 'W:\\envs')", "max('W:\\runs', 'W:\\envs')", "count('W:\\runs', 'W:\\envs')", "percent('W:\\runs', 'W:\\')", "mean('W:\\runs', 'W:\\envs')", "age('W:\\runs')"]) assert.doesNotMatch(await said(f), /[a-z]+\(/, f);
});

test("一张图里几块同样的条共用一把尺；差得太多的各画各的，写明不能跨块比", async () => {
  const { scalesOf, madeBy, nameOfPanel } = await core("design.js");
  const of = (n) => ({ mark: "before_after", data: [{ from: "changes", path: `W:\\${n}`, older_scan_id: "scan-then" }] });
  let c = (await draw([of("runs"), of("docker"), of("cache")], MIXED.工作盘, { scan_id: "scan-now" })).chart;
  assert.equal(new Set(c.panels.map((p) => scalesOf(c).of(p))).size, 1);
  assert.deepEqual([scalesOf(c).apart, /各画各的刻度/.test(madeBy(c))], [false, false]);
  assert.deepEqual(c.panels.map(nameOfPanel), ["runs 以前和现在", "docker 以前和现在", "cache 以前和现在"]);
  // 48 GB 和 600 MB：共用的话小的看不见
  c = (await draw([{ mark: "bars", data: [{ from: "children", path: "W:\\datasets" }] }, { mark: "bars", data: [{ from: "total", path: "W:\\runs\\draft\\events" }, { from: "total", path: "W:\\runs\\final\\events" }] }], MIXED.工作盘, { scan_id: "scan-now" })).chart;
  assert.ok(scalesOf(c).apart && /各画各的刻度/.test(madeBy(c)));
  // 个数和大小不是一把尺
  c = (await draw([{ mark: "bars", data: [{ from: "children" }] }, { mark: "bars", measure: "files", data: [{ from: "children" }] }])).chart;
  assert.deepEqual([scalesOf(c).apart, nameOfPanel(c.panels[1])], [false, "各有多少个文件"]);
});

test("估的记号跟着数走（AI-72）：有一步是估的，后面算出来的、标题、表格、给模型的、存成文字的、正文、下一条算式，每一处都是估的", async () => {
  const { doubtful, sourcesOf } = await core("numbers.js");
  const steps = [{ from: "total", name: "环境", path: `${D}\\envs` }, { from: "calc", name: "数据", formula: `-size('${D}\\datasets')` }];
  // 估的那一步放在第几步都一样；没有估的就一个「约」也没有
  for (const at of [null, 0, 1, 2]) {
    const l = steps.slice();
    if (at !== null) l.splice(at, 0, { from: "calc", name: "能清的", formula: "-90 GB" });
    const left = Math.round((size(D) - size(`${D}\\envs`) - size(`${D}\\datasets`)) / GB) - (at === null ? 0 : 90);
    const p = await draw({ mark: "waterfall", data: [{ from: "total", name: "现在" }, ...l] }, disk, { title: `清理以后剩 ${left} GB` });
    const est = at !== null;
    assert.equal(!!p.rows.at(-1).est, est);
    assert.deepEqual(p.rows.slice(1, -1).map((r) => [r.name, !!r.est]), l.map((x) => [x.name, x.name === "能清的"]));
    assert.equal(p.chart.title, `清理以后剩${est ? "约" : ""} ${left} GB`);
    for (const text of [designText(p.chart), designToModel(p.chart)]) assert.equal(new RegExp(`约 ${left} GB`).test(text), est, text);
    const from = sourcesOf([{ role: "tool", ok: true, text: designToModel(p.chart), chart: p.chart }]);
    assert.deepEqual(doubtful(`清完剩 ${left} GB。`, from), est ? { [`${left} GB`]: "est" } : {});
  }
  // 拿估的再算，隔几条都是估的；不出自扫描里任何一处的才写「另有」
  const r = await calculate({ scan_id: "s1", formulas: ["一半 = 300 GB * 0.5", `再减 = 一半 - size('${D}\\envs')`, `占比 = share('${D}\\envs', 再减)`, `真的 = size('${D}\\envs')`] });
  assert.deepEqual(r.calc.map((x) => !!x.own), [true, true, true, false]);
  const bars = (formula) => draw({ mark: "bars", data: [{ from: "calc", name: "压缩以后", formula }, { from: "total", name: "runs", path: `${D}\\runs` }] });
  assert.ok(!(await bars(`size('${D}\\runs') * 0.4`)).guessed);
  assert.equal((await bars("40 GB")).guessed, 40 * GB);
});

// 两次扫描的假盘：`now`、`then` 写 路径 → GB（只写最里面的），`shut` 是没能读的，`more` 是别的情况
function twoScans(now, then, { shut = {}, mounted = {}, state = {}, unread = {}, limit = 500, root = "D:\\r" } = {}) {
  const has = { new: now, old: then };
  const calls = [];
  const under = (s, path) => Object.entries(has[s]).filter(([p]) => p === path || p.startsWith(`${path}\\`));
  const node = (s, path) => {
    const l = under(s, path);
    const closed = (shut[s] ?? []).includes(path);
    const away = (mounted[s] ?? []).includes(path);
    if (!l.length && !closed && !away && path !== root) throw new Error(`${path} is not in scan ${s} (paths are absolute)`);
    return { path, name: path.split("\\").at(-1), kind: l.length === 1 && l[0][0] === path ? "file" : "dir", files: l.length, size_on_disk: closed || away ? 0 : sum(l, 1) * GB, ...(closed && { flags: ["access_denied"] }), ...(away && { location: { not_scanned: "another drive is mounted here" } }) };
  };
  const tools = {
    list_scans: () => ({ scans: Object.keys(has).map((s) => ({ scan_id: s, state: state[s] ?? "done", roots: [root], finished_at: s === "new" ? "2026-12-28T10:00:00Z" : "2026-12-01T10:00:00Z", ...(unread[s] && { unreadable_folders: unread[s] }) })) }),
    describe: ({ scan_id: s, path = root }) => ({ ...node(s, path), ...(mounted[s] && { not_scanned: mounted[s].filter((p) => p.startsWith(`${path}\\`)).map((p) => ({ path: p })) }) }),
    list_children: ({ scan_id: s, path = root }) => {
      const inside = [...new Set([...Object.keys(has[s]), ...(shut[s] ?? []), ...(mounted[s] ?? [])].filter((p) => p.startsWith(`${path}\\`)).map((p) => p.split("\\").slice(0, path.split("\\").length + 1).join("\\")))];
      const items = inside.map((p) => node(s, p)).sort((a, b) => b.size_on_disk - a.size_on_disk);
      return { folder: node(s, path), total: items.length, items: (shut[s] ?? []).includes(path) ? [] : items.slice(0, limit) };
    },
  };
  globalThis.sk = { tools: { call: async (name, a) => (calls.push(name), structuredClone(tools[name](a ?? {}))) } };
  return calls;
}
const R = "D:\\r";
const changed = async (mark, from = "changes") => (await design({ scan_id: "new", title: "看看", panels: [{ mark, data: [{ from, older_scan_id: "old" }] }] }, { now: disk.NOW, missing: [], notes: {} })).panels[0];

test("没看到不等于没有了（AI-76）：没能读的、没进去的不画也不算进合计，图下面写明；真的删了的照样是没有了", async () => {
  const then = { [`${R}\\keep\\a`]: 10, [`${R}\\gone\\b`]: 7, [`${R}\\secret\\c`]: 40, [`${R}\\usb\\d`]: 20 };
  const now = { [`${R}\\keep\\a`]: 15 };
  for (const from of ["changes", "where_changed"]) {
    twoScans(now, then, { shut: { new: [`${R}\\secret`] }, mounted: { new: [`${R}\\usb`] } });
    let p = await changed("waterfall", from);
    assert.deepEqual(p.rows.map((r) => [r.name.split("\\")[0], r.value / GB]), [["以前", 17], ["gone", -7], ["keep", 5], ["现在", 15]], from);
    assert.match(cutOf(p), /这次没能读 D:\\r\\secret；这次没有进 D:\\r\\usb 里面去扫：有多大不知道，没有画，也没有算进去。/);
    // （倒过来：以前没能读，这次读到了，不是「新来的」）
    twoScans(then, now, { shut: { old: [`${R}\\secret`] } });
    p = await changed("bars", from);
    assert.ok(!p.rows.some((r) => /secret/.test(r.name)), from);
    assert.match(cutOf(p), /以前那次没能读 D:\\r\\secret/);
  }
  // 两次都没能读的，不啰嗦
  twoScans(now, { [`${R}\\keep\\a`]: 10 }, { shut: { new: [`${R}\\secret`], old: [`${R}\\secret`] } });
  assert.equal(cutOf(await changed("bars")), "");
  // 固定的那种「变化」图也一样
  twoScans(now, then, { shut: { new: [`${R}\\secret`] } });
  const { collect, unseenOf, toModel, chartText, totalOf } = await core("charts.js");
  const c = await collect({ kind: "changes", scan_id: "new", older_scan_id: "old", path: R });
  assert.deepEqual(c.rows.map((r) => [r.name, (r.bytes - r.was) / GB]).sort(), [["gone", -7], ["keep", 5], ["usb", -20]]);
  assert.match(totalOf(c), /37\.0 GB → 15\.0 GB/);
  for (const text of [unseenOf(c), toModel(c), chartText(c)]) assert.match(text, /这次没能读 D:\\+r\\+secret/);
});

test("没看到的在很里面：追下去才碰到的，也从一路上的文件夹和合计里拿掉", async () => {
  const then = { [`${R}\\u\\app\\x`]: 30, [`${R}\\u\\app\\locked\\y`]: 50, [`${R}\\u\\doc\\z`]: 5 };
  twoScans({ [`${R}\\u\\app\\x`]: 34, [`${R}\\u\\doc\\z`]: 5 }, then, { shut: { new: [`${R}\\u\\app\\locked`] } });
  const p = await changed("waterfall", "where_changed");
  assert.deepEqual(p.rows.map((r) => r.value / GB), [35, 4, 39]);
  assert.match(cutOf(p), /这次没能读 D:\\r\\u\\app\\locked/);
});

test("一边列不全：不在单子里的不当成没有了，一个个去问；没扫完的扫描不拿来比", async () => {
  const then = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`${R}\\f${i}`, 10 + i]));
  twoScans({ ...then, [`${R}\\f0`]: 1, [`${R}\\big`]: 50 }, then, { limit: 4 });
  const p = await changed("bars");
  assert.deepEqual(p.rows.map((r) => [r.name, r.value / GB]), [["big", 50]]); // （f0 两边都没列出来，没有说它变了）
  for (const s of ["new", "old"]) {
    twoScans(then, { ...then, [`${R}\\f0`]: 1 }, { state: { [s]: "cancelled" } });
    await assert.rejects(changed("bars"), /wasn't finished[^]*isn't known, it is not 0/);
  }
});

test("两次没能读的文件夹不一样多：变化图和算式都写明，变了的可能有一部分只是没读到", async () => {
  twoScans({ [`${R}\\a`]: 4 }, { [`${R}\\a`]: 9 }, { unread: { new: 12 } });
  assert.match(cutOf(await changed("bars")), /没能读的文件夹，以前那次 0 个，这次 12 个/);
  const r = JSON.parse((await calculate({ scan_id: "new", formulas: [`x = size('${R}\\a') - size('old::${R}\\a')`] })).text).results[0];
  assert.equal(r.is, "−5.0 GB");
  assert.match(JSON.stringify(r), /couldn't read some folders \(0 then, 12 now\)[^]*may be only that/);
  // 写成百分比也说（AI-81）
  const g = (await calculate({ scan_id: "new", formulas: [`甲 = size('${R}\\a')`, `乙 = size('old::${R}\\a')`, "长了 = growth(甲, 乙)", `占 = share('${R}\\a', '${R}')`] })).calc;
  assert.deepEqual(g.map((x) => /没能读/.test(String(x.said))), [false, false, true, false]);
  // 数目一样、地方不一样：问得到就写明是哪几处，问不到（太大）就说不一定是同样几个；真的是同样几处就不说
  const differ = async (left, right, files = 1) => {
    twoScans({ [`${R}\\a`]: 4 }, { [`${R}\\a`]: 9 }, { unread: { new: 1, old: 1 } });
    const { call } = sk.tools;
    sk.tools.call = async (name, a) => {
      if (name === "describe" && files > 1) return { ...(await call(name, a)), files };
      if (name !== "compare_folders") return call(name, a);
      assert.deepEqual(Object.keys(a).sort(), ["left_path", "left_scan_id", "limit", "moves", "right_path", "right_scan_id"]); // （多一个字段程序就不收）
      return { identical: false, same: {}, not_compared: [...left.map((path) => ({ path, side: "left", why: "could not be read" })), ...right.map((path) => ({ path, side: "right", why: "could not be read" }))] };
    };
    const text = cutOf(await changed("bars"));
    const { collect, unseenOf } = await core("charts.js");
    assert.equal(unseenOf(await collect({ kind: "changes", scan_id: "new", older_scan_id: "old", path: R })), text);
    return text;
  };
  assert.equal(await differ(["x\\locked"], ["y"]), "这次没能读 D:\\r\\x\\locked；以前那次没能读 D:\\r\\y：变了的，有一部分可能只是没读到。");
  assert.equal(await differ(["x", "z"], ["x", "z"]), "");
  assert.match(await differ(["x"], ["y"], 5e6), /两次扫描各有 1 个文件夹没能读，不一定是同样几个/);
});

test("算式里没看到的不是 0：没能读的、上一层没能读的、没进去的、没扫的盘；真的没有了才是 0", async () => {
  const then = { [`${R}\\a\\b\\c`]: 30, [`${R}\\usb\\d`]: 20, [`${R}\\del\\e`]: 6 };
  const of = async (path) => (await calculate({ scan_id: "new", formulas: [`x = size('${path}') - size('old::${path}')`] })).text;
  const go = (more) => twoScans({ [`${R}\\z`]: 1 }, then, more);
  go();
  assert.match(await of(`${R}\\del\\e`), /−6\.0 GB/);
  go({ shut: { new: [`${R}\\a`] } });
  assert.match(await of(`${R}\\a`), /couldn't read [^]*it is not 0/);
  assert.match(await of(`${R}\\a\\b\\c`), /couldn't read [^]*it is not 0/);
  go({ mounted: { new: [`${R}\\usb`] } });
  assert.match(await of(`${R}\\usb\\d`), /didn't go into [^]*it is not 0/);
  go({ state: { new: "cancelled" } });
  assert.match(await of(`${R}\\del\\e`), /wasn't finished/);
  // 图里那一行不画，写明；一行也没有就不画
  go({ shut: { new: [`${R}\\a`] } });
  const { panels: [p] } = await design({ scan_id: "new", title: "看看", panels: [{ mark: "bars", data: [{ from: "calc", name: "a 的变化", formula: `size('${R}\\a') - size('old::${R}\\a')` }, { from: "calc", name: "删了的", formula: `size('${R}\\del') - size('old::${R}\\del')` }, { from: "calc", name: "新来的", formula: `size('${R}\\z')` }, { from: "total", path: `${R}\\a`, name: "a" }] }] }, { now: disk.NOW, missing: [], notes: {} });
  assert.deepEqual(p.rows.map((r) => r.name).sort(), ["删了的", "新来的"].sort());
  assert.match(cutOf(p), /这次没能读 D:\\r\\a：有多大不知道，没有画，也没有算进去。/);
  assert.match(trueOf(p.rows.find((r) => r.name === "删了的")), /del 在这次扫描里没有，按 0 算/);
});

test("标题里的「大半」「几十」：说的是谁就看谁，别的一块不替它作保；带单位的约数怎么写都不放过", async () => {
  const rows = (l) => ({ total: 100, mark: "bars", measure: "size", rows: l.map(([name, value]) => ({ name, value })) });
  const [a, b] = [rows([["runs", 40], ["models", 30], ["envs", 6]]), rows([["cache", 90], ["logs", 10]])];
  const left = (text, ...panels) => withoutTrueHalves(text, panels) !== text;
  assert.deepEqual(["envs 占了一大半", "runs 占了一大半", "runs 和 models 占了一大半", "几个文件夹占了大半", "占了大半"].map((x) => left(x, a)), [false, false, true, true, false]);
  assert.deepEqual([left("envs 占了一大半", a, b), left("cache 占了一大半", a, b), left("占了一大半", b)], [false, true, true]);
  for (const bad of ["几十 GB", "几十来 GB", "几十个 GB", "dozens of GB", "dozens of gigabytes", "几十年"]) assert.equal(withoutTrueCounts(bad, [50]), bad);
  for (const fine of ["几十个文件", "dozens of files", "几十来个"]) assert.notEqual(withoutTrueCounts(fine, [50]), fine);
});

test("数字挨着汉字、不空格也认（AI-79）：有空格、没空格，正文和标题的结果都一样；日期和次序不算「多少」", async () => {
  const { doubtful, numbersOf, sourcesOf } = await core("numbers.js");
  const from = sourcesOf([{ role: "tool", ok: true, text: JSON.stringify({ size_on_disk_text: "34.0 GB", part_percent: 6, files: 48000 }) }]);
  const tight = (x) => x.replace(/ +/g, "");
  const texts = ["能腾出 900 GB。", "环境有 34 GB，占 6%。", "占了 95% 以上", "有 5000 个重复文件", "有 48000 个文件", "没有超过 900 GB 的文件", "清完剩 50 GB，约 3 TB 没动", "从 34 GB 涨到 77.5 GB"];
  for (const x of texts) assert.deepEqual(Object.keys(doubtful(tight(x), from)).map(tight), Object.keys(doubtful(x, from)).map(tight), x);
  assert.deepEqual(Object.keys(doubtful("能腾出900GB，环境有34GB。", from)), ["900GB"]);
  // 范围、减号、型号不受影响
  assert.deepEqual(["10-20 GB", "exp-12", "2-3 个"].map((x) => numbersOf(x).map((n) => n.said)), [["10", "20 GB"], ["12"], ["2", "3"]]);
  // 「多」「来」和写出来的单位（AI-84、AI-90）：没有的标出来，有的（924 GB 就是「900 多 GB」）不冤枉
  for (const x of ["900多GB", "900 多 GB", "900兆", "900 吉字节", "900 gigabytes", "900 gigs", "900 GBs", "900-GB", "900多个G", "900來GB", "900 Gbyte", "900 Gbytes", "5000多个文件", "5000 多个重复的", "900+ GB", "900+GB", "900+ gigabytes", "5000+ files", "5000+ 个文件", "8 百 GB", "1 万 GB", "7 万个文件", "7万个文件", "5 万多个文件", "10 多万个文件", "3.2 万个文件", "5 千个文件", "12 万文件", "2 百万个文件", "1 亿个文件", "1 万 2 千个文件", "3 万 5000 个文件", "5 thousand files", "3.2 million files", "12 thousand+ files", "5k files", "90 多%", "90+%"]) assert.equal(Object.keys(doubtful(`腾出 ${x}。`, from)).length, 1, x);
  const more = sourcesOf([{ role: "tool", ok: true, text: JSON.stringify({ size_on_disk_text: "924 GB", files: 38 }) }]);
  for (const x of ["900多GB", "920 多 GB", "924 吉字节", "924 gigabytes", "924-GB", "924 GBs", "900多个G", "30 多个文件", "30多个文件", "900+ GB", "920+GB", "30+ files"]) assert.deepEqual(doubtful(`一共 ${x}。`, more), {}, x);
  for (const x of ["800多GB", "930 多 GB", "924 兆", "924 megabytes", "40 多个文件", "50来个文件", "800+ GB", "40+ files"]) assert.equal(Object.keys(doubtful(`一共 ${x}。`, more)).length, 1, x);
  // 几万、几千（AI-94）：真有的不冤枉，差得多的照样标（和大小一样，四舍五入以后差 15% 以上也标）；「10 多」说的就是 10 到 20
  const many = (o) => sourcesOf([{ role: "tool", ok: true, text: JSON.stringify(o) }]);
  for (const [files, fine, bad] of [
    [48213, ["48213 个", "4.8 万个", "4.82 万个", "5 万个", "4 万多个", "4万多个", "5 万文件", "48 thousand files", "48k files", "4 万 8 千个", "4 万 8213 个"], ["48000 个", "4 万 8000 个", "4.7 万个", "6 万个", "5 万多个", "3 万多个", "4.8 千个", "48 万个", "50 thousand+ files", "4 万 7 千个"]],
    [12000, ["1.2 万个", "1 万多个", "12 thousand files"], ["1 万个", "2 万个", "2 万多个", "1.3 万个"]],
    [11000, ["1 万个", "1.1 万个"], ["1.2 万个"]],
    [5100, ["5 千个", "5 千多个", "5k files", "5.1k files"], ["1 万个", "6 千多个"]],
    [3400000, ["340 万个", "3.4 百万个", "3 百多万个", "3.4 million files"], ["34 万个", "3.4 亿个", "3.4 billion files"]],
  ]) {
    for (const x of fine) assert.deepEqual(doubtful(`一共 ${x}。`, many({ files })), {}, `${files}：${x}`);
    for (const x of bad) assert.equal(Object.keys(doubtful(`一共 ${x}。`, many({ files }))).length, 1, `${files}：${x}`);
  }
  for (const x of ["10 多 GB", "10+ GB", "11 GB"]) assert.deepEqual(doubtful(`一共 ${x}。`, many({ size_on_disk_text: "11 GB" })), {}, x);
  for (const x of ["20 多 GB", "20+ GB"]) assert.equal(Object.keys(doubtful(`一共 ${x}。`, many({ size_on_disk_text: "11 GB" }))).length, 1, x);
  assert.deepEqual(doubtful("占了 90 多%。", many({ used_percent: 93.4 })), {});
  assert.deepEqual(["5 千字节", "2024 文件夹", "5 百分点", "1 万，2 千个", "2024 年 3 万个"].map((x) => numbersOf(x).map((n) => n.said)), [["5 千字节"], ["2024"], ["5"], ["1 万", "2 千"], ["2024", "3 万"]]);
  // 加粗、代码、不换行的空格把数和单位分开了，也是一个数（AI-96）；隔着路径、代码、换行的不连
  const { lineOf } = await core("numbers.js");
  const { inlines } = await core("markdown.js");
  const inLine = (x) => numbersOf(lineOf(inlines(x)).text).map((n) => n.said);
  assert.deepEqual(["**900** GB", "*900*GB", "`900` GB", "**5** 万个", "**3** 万**5** 千个", "~~900~~ **GB**", "[900 GB](x)", "900\u00a0GB", "900\u202fGB", "９００　ＧＢ", "900\u200bGB"].map((x) => inLine(x).join("|")), ["900 GB", "900GB", "900 GB", "5 万", "3 万5 千", "900 GB", "900 GB", "900 GB", "900 GB", "900 GB", "900GB"]);
  assert.deepEqual(["900 `a.txt` GB", "900\nGB", "`v900` GB", "3 万\n5 千个", "[911](x)5 GB"].map((x) => inLine(x).join("|")), ["900", "900", "", "3 万|5 千", "911|5 GB"]);
  const small = many({ size_on_disk_text: "12 GB", files: 38, used_percent: 61 });
  for (const x of ["**900** GB", "`900` GB", "**50000** 个文件", "**5** 万个文件", "**90**%", "900\u00a0GB"]) assert.equal(Object.keys(doubtful(`里面有 ${x}。`, small)).length, 1, x);
  for (const x of ["**12** GB", "`12` GB", "**38** 个文件", "**61**%", "12\u00a0GB"]) assert.deepEqual(doubtful(`里面有 ${x}。`, small), {}, x);
  // 夹着看不见的字也认；写在代码里、是查到过的文件夹名字的，不算数（AI-98、AI-99）
  for (const c of ["\u034f", "\u061c", "\u2061", "\u2066", "\ufe0f", "\u00ad"]) assert.deepEqual(numbersOf(`9${c}00 ${c}GB`).map((n) => n.value), [900 * GB], escape(c));
  const { placesIn, plainly } = await core("numbers.js");
  for (const x of ["有 900 GB。", "９１５　ＧＢ", "9\u200b1㎇😀e\u03015", ""]) {
    const [places, plain] = [placesIn(x), plainly(x)];
    assert.equal(places.length, plain.length + 1);
    for (let i = 0; i <= plain.length; i++) assert.ok(plainly(x.slice(0, places[i])).startsWith(plain.slice(0, i)), `${x} ${i}`);
  }
  const known = { resolve: (x) => (x === "2024" ? "C:\\data\\2024" : null) };
  assert.deepEqual(doubtful("`2024` folders", small, known), {});
  assert.equal(Object.keys(doubtful("`2025` folders", small, known)).length, 1);
  // 问的是多大以上的，加粗了也还是条件；说能腾出的，加粗了也不是
  const asked = sourcesOf([{ role: "tool", ok: true, text: JSON.stringify({ query: ">900gb", count: 0 }) }]);
  for (const x of ["没有超过 **900** GB 的文件", "没有超过 **900 GB** 的文件", "没有超过 900 GB 的文件"]) assert.deepEqual(doubtful(x, asked), {}, x);
  for (const x of ["能腾出超过 **900** GB 的空间", "能腾出超过 **900 GB** 的空间", "能腾出超过 900 GB 的空间"]) assert.equal(Object.keys(doubtful(x, asked)).length, 1, x);
  // 合成一个数（AI-97）：「3万5」是 35000，后半截带单位的也合；日期、大过前半截的不合
  assert.deepEqual(["3万5", "2千5", "1 万 2 千 3 百", "1 亿 2 千万", "2 千 5 百 GB", "3 万 50 个", "1 万 2 千 5", "2 千 3 千", "3 万 5 月", "3 万 2024 年"].map((x) => numbersOf(x).map((n) => Math.round(n.value / (n.kind === "size" ? GB : 1))).join("|")), ["35000", "2500", "12300", "120000000", "2500", "30050", "12500", "2000|3000", "30000|5", "30000|2024"]);
  assert.ok(numbersOf("能清掉3万5的重复文件").every((n) => !n.label));
  assert.deepEqual(doubtful("一共 1 千 3 百 GB，3 万 5000 文件。", many({ size_on_disk_text: "1300 GB", files: 35000 })), {});
  // 名字里的不是数
  assert.deepEqual(numbersOf("exp12 和 llama3、v2.5 里").map((n) => n.said), []);
  // 标题：没有的数两种写法都拿掉，有的两种写法都留着；估的两种写法都补上「约」
  const bars = { mark: "bars", data: [{ from: "total", path: `${D}\\envs` }, { from: "total", path: `${D}\\datasets` }] };
  const kept = async (title, panel = bars) => (await draw(panel, disk, { title })).chart.title;
  const envs = Math.round(size(`${D}\\envs`) / GB);
  for (const f of [(x) => x, tight]) {
    assert.notEqual(await kept(f("能腾出 900 GB")), f("能腾出 900 GB"));
    assert.notEqual(await kept(f("垃圾占了 95%")), f("垃圾占了 95%"));
    assert.equal(await kept(f(`环境有 ${envs} GB`)), f(`环境有 ${envs} GB`));
    assert.match(await kept(f("清理后剩 137 GB"), { mark: "waterfall", data: [{ from: "total", name: "现在" }, { from: "calc", name: "缓存", formula: "-400 GB" }] }), /约 137 ?GB/);
    // 日期、第几个照样能写
    for (const fine of ["11 月 30 日以来变了什么", "2026 年攒下的", "第 2 大的是谁", "第 3 季度"]) assert.equal(await kept(f(fine)), f(fine));
    // 编号不是「多少」：「方案2」「图3」照样能叫；后面数着东西的、大的、带单位的还是要核对
    for (const fine of ["省事的是方案2", "方案2：先清缓存", "方案3的结果", "清掉第一批（批次1）"]) assert.equal(await kept(fine), fine);
    for (const bad of ["腾出90", "剩下9GB", "清掉3个", "放了5年", "多出12%", "能删12万文件", "减少10万", "多出3亿文件", "清掉5千文件", "共20文件夹", "能删15文件", "剩3T", "占9成", "快了12倍", "省12块钱", "剩下 9 GB", "清掉3 个", "能腾出15+ TB", "能腾出15+TB"]) assert.notEqual(await kept(bad), bad, bad);
    const named = await draw({ mark: "bars", data: [{ from: "total", path: `${D}\\envs`, name: "方案2" }, { from: "total", path: `${D}\\datasets`, name: "算0" }] });
    assert.deepEqual(named.rows.map((r) => r.name).sort(), ["方案2", "算0"].sort());
    // 过了多久是「多少」
    assert.notEqual(await kept(f("放了 18 个月没动")), f("放了 18 个月没动"));
  }
});

test("「大半」说的那样东西图上没有，就不作数（AI-80）；没说是谁、说的是所在的文件夹，看最大的一项；英文的 most of 一样", async () => {
  const p = { total: 100, mark: "bars", measure: "size", from: [{ from: "children", path: "D:\\资料" }], rows: [["模型文件", 60], ["视频", 30], ["envs", 6]].map(([name, value]) => ({ name, value })) };
  const left = (text) => withoutTrueHalves(text, [p]) !== text;
  for (const fine of ["占了大半", "一个文件夹就占了大半", "资料里大半是模型", "模型文件占了一大半", "几个文件夹占了大半", "Most of it is 模型文件", "One folder takes up most of the space"]) assert.ok(left(fine), fine);
  for (const bad of ["缓存占了大半", "视频占了一大半", "垃圾占了一半以上", "envs is most of it", "the cache is more than half"]) assert.ok(!left(bad), bad);
  for (const bad of ["能腾出九百多 GB", "能腾出几万兆", "能腾出一个 T", "腾出两个多 TB"]) assert.notEqual((await draw({ mark: "bars", data: [{ from: "total", path: `${D}\\envs` }, { from: "total", path: `${D}\\datasets` }] }, disk, { title: bad })).chart.title, bad);
});

test("火焰图里没能读的也写明（AI-85）：一处处问的写出是哪几个；一次问完的，更里面的写有几个", async () => {
  const now = { [`${R}\\a\\x`]: 5, [`${R}\\a\\b\\y`]: 9, [`${R}\\c\\z`]: 3 };
  const shut = { new: [`${R}\\top`, `${R}\\a\\b\\deep`] };
  const flame = async (mark) => (await design({ scan_id: "new", title: "看看", panels: [{ mark, data: [{ from: "children" }], levels: 4 }] }, { missing: [], notes: {} })).panels[0];
  twoScans(now, {}, { shut });
  for (const mark of ["flame", "polar"]) assert.match(cutOf(await flame(mark)), /没能读 D:\\r\\top；这次没能读 D:\\r\\a\\b\\deep：有多大不知道/);
  twoScans(now, {}, { shut });
  const { call } = sk.tools;
  const row = (path, kind, gb, unread) => ({ path, kind, size_on_disk: gb * GB, files: 1, measures: { all: { by_class: [], ...(unread && { unread_folders: unread }) } } });
  sk.tools.list = async () => [{ name: "survey" }];
  sk.tools.call = async (name, a) => (name === "survey" ? { tables: { large: { rows: [row(`${R}\\a`, "folder", 14, 1), row(`${R}\\a\\b`, "folder", 9, 1), row(`${R}\\a\\b\\y`, "file", 9), row(`${R}\\a\\x`, "file", 5), row(`${R}\\c`, "folder", 3), row(`${R}\\c\\z`, "file", 3)] } }, next: null } : call(name, a));
  const p = await flame("flame");
  assert.equal(cutOf(p), "这次没能读 D:\\r\\top：有多大不知道，没有画，也没有算进去。更里面还有 1 个文件夹没能读，图上没有。");
});

test("只看一次扫描时，没能读的文件夹也说一声（AI-82）：不画成 0，图下面写明；固定的图也一样", async () => {
  twoScans({ [`${R}\\a`]: 5, [`${R}\\b`]: 3 }, {}, { shut: { new: [`${R}\\secret`] } });
  const p = (await design({ scan_id: "new", title: "看看", panels: [{ mark: "tree", data: [{ from: "children", path: R }] }, { mark: "bars", measure: "files", data: [{ from: "children" }] }] }, { missing: [], notes: {} })).panels;
  for (const x of p) assert.match(cutOf(x), /这次没能读 D:\\r\\secret：有多大不知道，没有画，也没有算进去。/), assert.ok(!x.rows.some((r) => /secret/.test(r.name)) && !x.cut);
  const { collect, unseenOf } = await core("charts.js");
  assert.match(unseenOf(await collect({ kind: "share", scan_id: "new", path: R })), /这次没能读 D:\\r\\secret/);
});

test("算式里有列不全的过滤式：没核对到的有多少，数得出来", async () => {
  const files = filesDisk(randomly(3), true);
  globalThis.sk = { tools: { call: async (name, a) => structuredClone(files.tools[name](a ?? {})) } };
  const c = await design({ scan_id: "s1", title: "看看", panels: [{ mark: "bars", data: [{ from: "calc", name: "能删的", formula: `size('*.iso') + size('${ROOT}\\a')` }, { from: "calc", name: "别的", formula: `size('${ROOT}\\d')` }] }] }, { missing: [] });
  const [r] = c.panels[0].rows.filter((x) => x.name === "能删的");
  assert.ok(r.members.length === 1 && r.count > 500, JSON.stringify(r).slice(0, 300));
});

test("瀑布图里量过的、过滤式的、清理建议的、算式的步子随便混着放（AI-78）：每一步只减还没减过的，最后剩的和逐个文件算的一样", async () => {
  const by = randomly(7);
  const tally = { exact: 0, unclear: 0, refused: 0 };
  for (let round = 0; round < 120; round++) {
    const files = filesDisk(by, round % 3 === 0);
    globalThis.sk = { tools: { call: async (name, a) => structuredClone(files.tools[name](a ?? {})) } };
    const steps = Array.from({ length: 2 + by.rand(3) }, (_, i) => {
      const l = files.leaf();
      const text = `size('${l.query ? `${l.query} in ${l.at}` : l.at}')`;
      const kind = i ? by.rand(4) : 0;
      // （最后一步是很大的正数时，它说的是「现在一共」，不是又多了多少：这里不放）
      if (kind === 1 && worth(l.is) > 0.3 * worth({ R: new Set(files.all), N: new Set() })) return { d: { from: "calc", name: `步${i}`, formula: `-${text}` }, less: true, is: l.is };
      if (kind === 0) return { d: { from: "calc", name: `步${i}`, formula: `-${text}` }, less: true, is: l.is };
      if (kind === 1) return { d: { from: "calc", name: `步${i}`, formula: text }, less: false, is: l.is };
      if (kind === 2) return { d: { from: "cleanup", name: `步${i}` }, less: true, is: { R: new Set(files.candidates().flatMap((p) => files.under(p))), N: new Set(), O: new Set() } };
      return { d: { from: "total", name: `步${i}`, path: l.at, ...(l.query && { query: l.query }) }, less: true, is: l.is };
    });
    if (steps.some((x) => !x.is.R.size)) continue;
    const whole = { R: new Set(files.all), N: new Set(), O: new Set() };
    const after = steps.reduce((l, x) => [...l, (x.less ? minus : plus)(l.at(-1), x.is)], [whole]);
    const c = await design({ scan_id: "s1", title: "看看", panels: [{ mark: "waterfall", data: [{ from: "total", name: "现在" }, ...steps.map((x) => x.d)] }] }, { missing: [] }).catch(() => null);
    const rows = c?.panels[0]?.rows;
    const say = () => JSON.stringify(steps.map((x) => x.d)).replaceAll(ROOT.replace("\\", "\\\\"), "~");
    if (!rows) {
      tally.refused++;
      continue;
    }
    const last = rows.at(-1);
    if (last.est) assert.ok(last.maybe, say()), tally.unclear++;
    else assert.ok(Math.abs(last.value - worth(after.at(-1))) < 1, `${say()}：剩 ${last.value / GB}，应该是 ${worth(after.at(-1)) / GB}`), tally.exact++;
    assert.ok(Math.abs(sum(rows.slice(0, -1)) - last.value) < 1, `一步一步加起来不是最后的：${say()}`);
    // （一步说不清，后面的「最后」就说不清，不会又变准）
    if (rows.slice(1, -1).some((r) => r.maybe)) assert.ok(last.maybe, say());
  }
  console.log(`随机瀑布图：对 ${tally.exact}，说不清 ${tally.unclear}，不画 ${tally.refused}`);
  assert.ok(tally.exact > 60, JSON.stringify(tally));
});

test("程序会 survey 时一次问完整个扫描：和一处一处问的画出来一样，少问几十次；问不到就照旧一处一处问", async () => {
  const drawn = async (d, panel, scan_id) => {
    let calls = 0;
    globalThis.sk = { tools: { list: async () => Object.keys(d.tools).map((name) => ({ name })), call: async (name, a) => (calls++, structuredClone(await d.tools[name].run(a))) } };
    const c = await design({ scan_id, title: "看看", panels: [panel] }, { now: disk.NOW, missing: [], notes: {} });
    const rows = c.panels[0].rows.map(({ name, path, value, level, start, from, at, class: k, dir }) => ({ name, path, value, level, start, from, at, class: k, dir }));
    return { rows, calls, p: c.panels[0] };
  };
  for (const [d, scan_id] of [[disk, "s1"], ...Object.values(MIXED).map((x) => [x, "scan-now"])]) {
    for (const panel of [
      { mark: "calendar", data: [{ from: "months" }] },
      { mark: "calendar", data: [{ from: "months", query: "*.iso;*.ckpt;*.mp4" }] },
      { mark: "area", data: [{ from: "months", step: "year" }] },
      { mark: "line", data: [{ from: "months", step: "quarter" }], running: true },
      { mark: "bars", data: [{ from: "months" }], measure: "files" },
      { mark: "flame", data: [{ from: "children" }], levels: 4 },
      { mark: "polar", data: [{ from: "children" }], levels: 3 },
    ]) {
      const slow = await drawn(d, panel, scan_id).catch((e) => e.message);
      const fast = await drawn(surveying(d), panel, scan_id).catch((e) => e.message);
      const say = JSON.stringify(panel);
      if (typeof slow === "string") {
        assert.equal(typeof fast, "string", say);
        continue;
      }
      if (panel.levels) {
        // （一次问完的看得更全：小一点的文件夹里面也有，文件夹是哪一类也知道）
        const spot = (r) => `${r.level} ${r.path} ${r.value} ${r.from.toFixed(9)}`;
        const [was, is] = [slow, fast].map((x) => x.rows.map(spot));
        assert.deepEqual(was.filter((x) => !is.includes(x)), [], say);
        const looked = new Set(slow.rows.map((r) => r.path?.split("\\").slice(0, -1).join("\\")));
        for (const r of fast.rows.filter((x) => !was.includes(spot(x)))) assert.ok(!looked.has(r.path.split("\\").slice(0, -1).join("\\")), `${say} ${r.path}`);
      } else assert.deepEqual(fast.rows, slow.rows, say);
      assert.ok(!fast.p.hidden, say);
      assert.ok(fast.calls <= 8 || fast.calls < slow.calls / 3, `${say}：${slow.calls} 次变成 ${fast.calls} 次`);
      // （答到一半坏了：回到老办法）
      const bad = { tools: { ...surveying(d).tools, survey: { run: () => { throw new Error("too much"); } } } };
      assert.deepEqual((await drawn(bad, panel, scan_id)).rows, slow.rows, say);
    }
  }
});
