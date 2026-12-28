// 算式工具（core/calc.js）：数字一律由程序算，和扫描逐项对。
//   node --test tests/plugins/ai-chat/calc.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import * as disk from "./disk.mjs";

const core = (f) => import(new URL(`../../../plugins/spaceknife.ai-chat/web/core/${f}`, import.meta.url));
const { calculate, inWords, parse, pointsTo, work, written } = await core("calc.js");

const D = disk.HOME;
const GB = 2 ** 30;
let asked = [];
const use = (more = {}) => (globalThis.sk = { tools: { call: async (name, a) => (asked.push([name, a]), structuredClone(await (more[name] ?? disk.tools[name].run)(a))) } });
use();
const at = (path, scan_id = "s1") => disk.tools.describe.run({ scan_id, path }).size_on_disk;
const one = async (formula, o) => (await work([{ name: "x", formula }], "s1", { now: disk.NOW, ...o }))[0];
const value = async (formula, o) => {
  const r = await one(formula, o);
  assert.ok(r.x, `${formula}：${r.error}`);
  return r.x.value;
};
const why = async (formula, o) => (await one(formula, o)).error ?? "算出来了";

test("合计、差、占比、平均、个数、增长率：和扫描逐项对", async () => {
  const [models, runs, envs, all] = [at(`${D}\\models`), at(`${D}\\runs`), at(`${D}\\envs`), at(D)];
  assert.equal(await value(`size('${D}\\models', '${D}\\runs', '${D}\\envs')`), models + runs + envs);
  assert.equal(await value(`size('${D}\\models') + size("${D}\\runs")`), models + runs);
  assert.equal(await value(`size('${D}') - size('${D}\\models') - cleanup('${D}')`), all - models - envs);
  assert.equal(await value(`share(size('${D}\\models'), size('${D}'))`), models / all);
  assert.equal(await value(`size('*.ckpt') / files('*.ckpt')`), disk.tools.find.run({ query: "*.ckpt" }).matching_size_on_disk / 24);
  assert.equal(await value(`files('*.ckpt in ${D}\\runs')`), 24);
  assert.equal(await value(`avg(size('${D}\\models'), size('${D}\\runs'))`), (models + runs) / 2);
  assert.equal(await value(`max('${D}\\models', '${D}\\runs', '${D}\\envs')`), Math.max(models, runs, envs));
  assert.equal(await value(`free('D:') + cleanup('${D}')`), 380 * GB + envs);
  assert.equal(await value(`capacity('D:\\')`), 1000 * GB);
  assert.ok(Math.abs((await value(`days('${D}\\notes.txt')`)) - 2) < 0.01);
  // 和以前的扫描比：另一次扫描里的同一个地方
  use({ describe: (a) => ({ ...disk.tools.describe.run(a), ...(a.scan_id === "old" && { size_on_disk: disk.tools.describe.run(a).size_on_disk * 0.4 }) }) });
  assert.ok(Math.abs((await value(`growth(size('${D}\\runs'), size('old::${D}\\runs'))`)) - 1.5) < 1e-9);
  use();
});

test("写出来的文字：带单位，照抄就行", async () => {
  const said = async (formula) => written((await one(formula)).x);
  assert.equal(await said(`size('${D}\\envs')`), "34.0 GB");
  assert.equal(await said(`share(size('${D}\\models'), size('${D}'))`), "46.2%");
  assert.equal(await said(`size('${D}\\models') / size('${D}')`), "46.2%");
  assert.equal(await said(`files('${D}\\envs')`), "48,000 files");
  assert.match(await said(`size('${D}\\envs') / files('${D}\\envs')`), /^74\d(\.\d)? KB per file$/);
  assert.equal(await said(`size('${D}\\envs') - size('${D}\\models')`), "−214 GB");
  assert.equal(await said(`count('${D}\\envs', '${D}\\models')`), "2");
});

test("前面算过的可以按名字接着用；一条写错，别的照算", async () => {
  const known = new Map();
  const r = await calculate({ scan_id: "s1", formulas: [{ name: "三类", formula: `size('${D}\\models', '${D}\\runs')` }, { name: "坏的", formula: "size(" }, { name: "剩下", formula: `size('${D}') - 三类` }] }, { known, now: disk.NOW });
  const said = JSON.parse(r.text);
  assert.deepEqual(said.results.map((x) => !!x.error), [false, true, false]);
  assert.match(said.what_now, /Correct these.*estimate/);
  assert.equal(r.calc[1].value, at(D) - at(`${D}\\models`) - at(`${D}\\runs`));
  // 下一次调用、下一个问题里还认得
  const { earlier } = await core("calc.js");
  assert.equal(await value("share(剩下, 三类)", { known: earlier([{ calc: r.calc }]) }), r.calc[1].value / r.calc[0].value);
  assert.match(await why("没有的 * 2"), /no earlier result called "没有的"/);
});

test("单位混着加：说明白，不硬算", async () => {
  assert.match(await why(`size('${D}\\envs') + files('${D}\\envs')`), /a size and a number of files can't be added/);
  assert.match(await why(`size('${D}\\envs') - days('${D}\\notes.txt')`), /can't be taken from each other/);
  assert.match(await why(`size('${D}\\envs') * size('${D}\\runs')`), /means nothing/);
  assert.match(await why(`share(size('${D}\\envs'), files('${D}'))`), /different things/);
  assert.match(await why(`avg(size('${D}\\envs'), files('${D}'))`), /can't go together/);
  assert.match(await why(`size('${D}\\envs') / (files('*.nothing'))`), /divides by zero/);
});

test("一个装着另一个：提醒算了两次，给出去掉重复的数；比的不是一部分也说", async () => {
  const [envs, torch] = [at(`${D}\\envs`), at(`${D}\\envs\\torch21`)];
  for (const f of [`size('${D}\\envs', '${D}\\envs\\torch21')`, `size('${D}\\envs') + size('${D}\\envs\\torch21')`, `sum('${D}\\envs', '${D}\\envs\\torch21')`]) {
    const r = await one(f);
    assert.equal(r.x.value, envs + torch);
    assert.match(r.notes[0], /counted twice: D:\\ml\\envs\\torch21 is inside D:\\ml\\envs\. Without that it is 34\.0 GB/);
  }
  assert.match((await one(`size('${D}\\envs', '${D}\\envs')`)).notes[0], /there twice/);
  assert.match((await one(`size('${D}\\runs', '*.ckpt')`)).notes[0], /counted twice/);
  assert.match((await one(`share(size('${D}\\envs'), size('${D}\\runs'))`)).notes[0], /it is no part/);
  assert.match((await one(`size('${D}\\runs') - size('${D}\\envs')`)).notes[0], /not inside what it is taken from/);
  assert.deepEqual((await one(`size('${D}\\envs', '${D}\\runs')`)).notes, []);
});

test("过滤式一个都没对上：说出来，文件夹的名字该怎么写", async () => {
  assert.match((await one(`size('*envs* in ${D}')`)).notes[0], /nothing fits "\*envs\*": masks are for names of files, a folder of that name is '\\\\?name'/);
  assert.equal(await value(`size('\\envs in ${D}')`), at(`${D}\\envs`));
});

test("自己写的数也收：结果标成估的，再用它算出来的也是估的", async () => {
  const all = await work([{ name: "一半", formula: `size('${D}\\envs') * 0.5` }, { name: "每个", formula: "3 GB * 9" }, { name: "一起", formula: "一半 + 每个" }, { name: "真的", formula: `size('${D}\\envs')` }, { name: "没占", formula: `1 - share(size('${D}\\envs'), size('${D}'))` }], "s1", { now: disk.NOW });
  assert.deepEqual(all.map((r) => r.x.own), [true, true, true, false, false]);
  assert.equal(all[1].x.value, 27 * GB);
  const { text } = await calculate({ scan_id: "s1", formulas: [{ name: "每个", formula: "3 GB" }] });
  assert.match(text, /"is":"3\.0 GB","estimate":"a number of yours is in it/);
});

test("算式写得怪一点也认得；认不出的说清楚哪里不对", async () => {
  const envs = at(`${D}\\envs`);
  for (const f of [`=size('${D}\\envs')`, `SIZE("${D}\\envs")`, `size('${D.replaceAll("\\", "\\\\")}\\\\envs')`, `size('d:/ml/envs/')`, `（size('${D}\\envs')）×1`, `size('${D}\\envs') ÷ 1`]) assert.equal(await value(f), envs, f);
  for (const [f, what] of [["", /missing/], ["size(", /ends too early|ends where/], [`size('${D}`, /quote is not closed/], ["size()", /needs a path/], ["foo('x')", /there is no foo/], ["size('envs')", /write the whole path/], [`size('${D}\\没有这个')`, /There is no/], ["1 2", /left over/], [`size('${D}') $ 2`, /nothing a formula has/], ["constructor('x')", /there is no constructor/], ["__proto__ + 1", /no earlier result/], [`'${D}\\envs'`, /alone is no number/]]) assert.match(await why(f), what, f);
});

test("坏算式卡不死界面，也问不了程序很多次", async () => {
  const began = performance.now();
  for (const f of ["(".repeat(600), `${"size('*.a')+".repeat(60)}1`, "-".repeat(500), `'${"\\".repeat(599)}`, "a".repeat(100_000), `${"9".repeat(400)}*${"9".repeat(190)}`, `size('${"a ".repeat(290)}')`]) assert.ok((await one(f)).error, f.slice(0, 30));
  assert.ok(performance.now() - began < 300, `${Math.round(performance.now() - began)} 毫秒`);
  asked = [];
  await calculate({ scan_id: "s1", formulas: Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, formula: Array.from({ length: 9 }, (_, k) => `size('*.x${i * 9 + k}')`).join("+") })) });
  assert.ok(asked.length <= 60, `问了 ${asked.length} 次`);
  // 停下就停
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(work([{ name: "x", formula: `size('${D}')` }], "s1", { signal: stop.signal }));
});

test("只问只读的几样；指到哪里看得清", async () => {
  asked = [];
  await calculate({ scan_id: "s1", formulas: [{ name: "a", formula: `size('${D}\\envs') + cleanup('${D}') + free('D:') + size('*.ckpt')` }] });
  assert.deepEqual([...new Set(asked.map(([name]) => name))].sort(), ["cleanup_candidates", "describe", "find", "list_drives"]);
  assert.deepEqual(pointsTo("*.iso;>1gb in D:\\my stuff", "s1"), { scan_id: "s1", query: "*.iso;>1gb", path: "D:\\my stuff" });
  assert.deepEqual(pointsTo("s2::~\\a", "s1"), { scan_id: "s2", path: "~\\a" });
  assert.deepEqual(pointsTo("D:", "s1"), { scan_id: "s1", path: "D:\\" });
  // 绕路的写法不收，也没有去问程序
  asked = [];
  for (const x of [`${D}\\envs\\..\\runs`, `*.iso in ${D}\\..`, "s2::/a/../b"]) assert.match(await why(`size('${x}')`), /without "\." or "\.\."/, x);
  assert.deepEqual(asked, []);
  assert.equal(inWords(parse(`(size('${D}\\envs', '${D}\\runs') - 3 GB) / 2`)), "((envs + runs) − 3.0 GB) ÷ 2");
});

test("工具的结果里直接带派生数：占多少、多久没改、平均多大、列出来的合计、没列出来的还有多少", async () => {
  const { derived, summed } = await core("derive.js");
  const { fit } = await core("fit.js");
  const whole = at(D);
  const said = disk.tools.list_children.run({ path: `${D}\\models` });
  const v = derived(said, { whole, now: disk.NOW * 1000 });
  const all = at(`${D}\\models`);
  assert.deepEqual([v.part_of_scan, v.items[0].part, v.average_file], ["46%", `${Math.round((100 * said.items[0].size_on_disk) / all)}%`, "49.6 GB"]);
  assert.match(v.items[0].modified, /^20\d\d-\d\d-\d\d, \d+ days ago$/);
  // 裁短以后，合计的是真的留下来的那几项
  const { text } = fit(v, 330);
  const kept = JSON.parse(text).items.length;
  assert.ok(kept >= 2 && kept < 5, String(kept));
  const sum = said.items.slice(0, kept).reduce((n, x) => n + x.size_on_disk, 0);
  const more = summed(said, text);
  assert.match(more.listed, new RegExp(`^${kept}, together ${Math.round(sum / GB)}(\\.\\d)? GB \\(\\d+%\\)$`));
  assert.match(more.not_listed, new RegExp(`^${5 - kept}, together `));
  // 没有大小的、只有一项的、能清理的（可能套着）：不硬凑
  assert.deepEqual(summed({ items: [{ name: "a" }, { name: "b" }] }, '{"items":[{},{}]}'), {});
  assert.deepEqual(summed({ candidates: [{ size_on_disk: 1 }, { size_on_disk: 2 }] }, '{"candidates":[{},{}]}'), {});
  assert.deepEqual(derived(null), null);
});

test("正文里的数：查到过、算过的不动，估的标出来，对不上的写明没核对上；代码、路径、年份不管", async () => {
  const { doubtful, sourcesOf } = await core("numbers.js");
  const tool = (text, more) => ({ role: "tool", ok: true, text, ...more });
  const known = sourcesOf([
    { role: "user", text: "我想腾出 200 GB" },
    tool(JSON.stringify({ size_on_disk_text: "537 GB", files: 48047, items: [{ size_on_disk_text: "34.0 GB", part: "6.3%" }] })),
    tool("{}", { calc: [{ name: "剩下", value: 412.36 * GB, unit: { b: 1 }, data: true }, { name: "占", value: 0.4242, unit: {}, share: true, data: true }, { name: "估", value: 60 * GB, unit: { b: 1 }, own: true }] }),
    tool("{}", { chart: { panels: [{ measure: "size", total: 100 * GB, rows: [{ value: 25 * GB }, { value: 7 * GB, est: true, made: "7 GB" }] }] } }),
  ]);
  const said = (text) => doubtful(text, known);
  assert.deepEqual(said("一共 537 GB，envs 占 34 GB（6.3%），清完剩 412 GB，约 0.4 TB，占 42%。你要的 200 GB 够了。图上那一类 25 GB，正好 25%。"), {});
  assert.deepEqual(said("估计能省 60 GB，再加 7 GB。"), { "60 GB": "est", "7 GB": "est" });
  assert.deepEqual(said("| 名字 | 大小 |\n|---|---|\n| a | 99.5 GB |\n\n- 占了 **73%**\n- 有 48,047 个文件\n- 有 3,999 个文件"), { "99.5 GB": "unknown", "73%": "unknown", "3,999": "unknown" });
  // 文件名、说明是别人写的字：里面的数不算出处
  const named = sourcesOf([tool(JSON.stringify({ folder: { path: "D:\\99 GB", size_on_disk_text: "3.0 GB" }, items: [{ name: "88%.txt", path: "D:\\77.7 GB.iso", size_on_disk_text: "1.0 GB", what: "占 66 GB 的缓存" }], stands_out: [{ what: "one file, '55 GB.iso', is 91% of it (2.7 GB)", panel: {} }] }))]);
  assert.deepEqual(doubtful("99 GB、88%、77.7 GB、66 GB、55 GB；3 GB、1.0 GB、91%、2.7 GB", named), { "99 GB": "unknown", "88%": "unknown", "77.7 GB": "unknown", "66 GB": "unknown", "55 GB": "unknown" });
  assert.deepEqual(said("2026 年的 9 个项目，`>1gb` 和 `D:\\77 GB\\a`，快了 3 倍，10 到 12 点。\n\n```\n88 GB\n```"), {});
});
