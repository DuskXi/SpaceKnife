// 算式工具（core/calc.js）：数字一律由程序算，和扫描逐项对。
//   node --test tests/plugins/ai-chat/calc.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import * as disk from "./disk.mjs";
import { D as ROOT, FILTERS, filesDisk, minus, plus, randomly, worth } from "./files.mjs";
import { growth, SQUARE } from "./growth.mjs";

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

test("一个装着另一个：只算一次，说明白；比的不是一部分也说", async () => {
  const envs = at(`${D}\\envs`);
  for (const f of [`size('${D}\\envs', '${D}\\envs\\torch21')`, `size('${D}\\envs\\torch21') + size('${D}\\envs')`, `sum('${D}\\envs', '${D}\\envs\\torch21')`]) {
    const { x } = await one(f);
    assert.deepEqual([x.value, x.own, x.maybe], [envs, false, false], f);
    assert.match(x.notes[0], /counted once: D:\\ml\\envs\\torch21 is inside D:\\ml\\envs/);
    assert.deepEqual(x.said, ["torch21 在 envs 里面，只算了一次"]);
  }
  assert.equal(await value(`size('${D}\\envs', '${D}\\envs')`), envs);
  assert.equal(await value(Array(20).fill(`size('${D}\\envs')`).join(" + ")), envs);
  assert.equal(await value(`size('${D}\\runs', '*.ckpt')`), at(`${D}\\runs`));
  // 减去的也只减一次；加了又减的正好抵掉
  assert.equal(await value(`size('${D}') - size('${D}\\envs') - size('${D}\\envs\\torch21')`), at(D) - envs);
  assert.equal(await value(`size('${D}') - size('${D}\\envs') + size('${D}\\envs')`), at(D));
  // 盘的容量就是已用加剩余：再加一遍不会变多
  for (const [f, gb] of [["capacity('D:') - free('D:')", 620], ["capacity('D:') - used('D:')", 380], ["used('D:') + free('D:')", 1000], ["capacity('D:') + free('D:')", 1000], ["capacity('D:') + used('D:')", 1000], [`capacity('D:') + size('${D}')`, 1000]]) assert.equal(await value(f), gb * GB, f);
  assert.equal(await value(`used('D:') - size('${D}')`), 620 * GB - at(D));
  assert.match((await one(`share(size('${D}\\envs'), size('${D}\\runs'))`)).notes[0], /it is no part/);
  assert.match((await one(`size('${D}\\runs') - size('${D}\\envs')`)).notes[0], /not inside what it is taken from/);
  // 和以前那次扫描比，说的是长了多少，不是谁在谁里面
  const older = structuredClone(disk.tools.describe.run({ path: `${D}\\runs` }));
  use({ describe: (a) => (a.scan_id === "s0" ? { ...older, path: a.path, size_on_disk: 10 * GB } : disk.tools.describe.run(a)) });
  for (const f of [`size('${D}\\runs') - size('s0::${D}\\runs')`, `(size('${D}') - size('${D}\\runs')) - (size('s0::${D}') - size('s0::${D}\\runs'))`]) assert.deepEqual((await one(f)).notes, [], f);
  use();
  // 过滤式没写在哪找，找的是整个扫描
  assert.match((await one(`size('${D}\\runs') - size('*.safetensors')`)).notes[0], /model\.safetensors is not inside what it is taken from/);
  assert.deepEqual((await one(`size('${D}\\runs') - size('*.ckpt')`)).notes, []); // （检查点真的都在里面）
  for (const f of [`size('${D}\\runs') - size('*.ckpt in ${D}\\runs')`, `size('${D}') - size('*.ckpt')`, "size('*.ckpt') - size('*.ckpt;>1gb')"]) assert.deepEqual((await one(f)).notes, [], f);
  assert.deepEqual((await one(`size('${D}\\envs', '${D}\\runs')`)).notes, []);
  // 前面算过的再加，也认得出
  const all = await work([{ name: "甲", formula: `size('${D}\\envs')` }, { name: "乙", formula: `甲 + size('${D}\\envs\\torch21')` }], "s1");
  assert.equal(all[1].x.value, envs);
});

test("过滤式列不全时：再问一次就算得准的，去掉重复；怎么问都说不清的，标出来", async () => {
  // 三千个文件：iso 和 log 各半，都叫 step-…，一半在 x 里、一半在 y 里，大小从 1 MB 到 3 GB
  const all = Array.from({ length: 3000 }, (_, i) => ({ path: `${D}\\${i % 4 < 2 ? "x" : "y"}\\step-${i}.${i % 2 ? "iso" : "log"}`, bytes: (i + 1) * 2 ** 20 }));
  const fits = (f, q) => {
    const l = q.split(";").map((x) => x.trim());
    const masks = l.filter((x) => !/^[<>|]/.test(x));
    const over = l.filter((x) => x.startsWith(">")).map((x) => Number(/\d+/.exec(x)[0]) * 2 ** 20);
    const name = f.path.split("\\").at(-1);
    return (!masks.length || masks.some((m) => new RegExp(`^${m.replaceAll(".", "\\.").replaceAll("*", ".*")}$`).test(name))) && over.every((n) => f.bytes > n);
  };
  const inside = (f, at) => !at || at === D || f.path.startsWith(`${at}\\`);
  const sum = (l) => l.reduce((n, f) => n + f.bytes, 0);
  const pick = (test) => sum(all.filter(test));
  use({
    describe: ({ path = D }) => ({ path, kind: "dir", files: all.filter((f) => inside(f, path)).length, size_on_disk: pick((f) => inside(f, path)) }),
    find: ({ path = D, query, limit }) => {
      const l = all.filter((f) => inside(f, path) && fits(f, query));
      return { under: path, query, matching_files: l.length, matching_size_on_disk: sum(l), more: l.length > limit, results: l.slice(0, limit).map((f) => ({ path: f.path, size_on_disk: f.bytes })) };
    },
  });
  const X = `${D}\\x`;
  const both = (...qs) => pick((f) => qs.some(([q, at]) => inside(f, at) && fits(f, q)));
  for (const [formula, right] of [
    ["size('*.iso') + size('step-*')", both(["*.iso"], ["step-*"])],
    ["size('*.iso', '*.log')", sum(all)],
    ["size('*.iso') + size('>1000mb')", both(["*.iso"], [">1000mb"])],
    [`size('*.iso', '${X}')`, pick((f) => inside(f, X) || fits(f, "*.iso"))],
    [`size('*.iso in ${X}', '${X}')`, pick((f) => inside(f, X))],
    [`size('*.iso', '*.log in ${X}')`, both(["*.iso"], ["*.log", X])],
    [`size('*.iso', 'step-1* in ${X}')`, both(["*.iso"], ["step-1*", X])],
    ["files('*.iso') + files('step-*')", 3000],
  ]) {
    const { x, error } = await one(formula);
    assert.equal(error, undefined, formula);
    assert.deepEqual([x.value, x.maybe, x.own], [right, false, false], formula);
  }
  // 三个都有重叠：两两去掉会去多了，不当成准的
  const three = (await one("size('*.iso') + size('>1000mb') + size('step-2*;>500mb')")).x;
  assert.equal(three.maybe, true);
  assert.deepEqual(three.said, ["重复的只算了一次", "可能多算或少算，说不清"]);
  use();
});

test("过滤式一个都没对上：说出来，文件夹的名字该怎么写", async () => {
  assert.match((await one(`size('*envs* in ${D}')`)).notes[0], /nothing fits "\*envs\*": masks are for names of files, a folder of that name is '\\\\?name'/);
  assert.equal(await value(`size('\\envs in ${D}')`), at(`${D}\\envs`));
});

test("随机的盘、随机的几处和过滤式加在一起：和一个一个数的一样，不然就说说不清", async () => {
  const { rand, pick } = randomly(7);
  const DIRS = ["", "a", "a\\b", "a\\b\\c", "d", "d\\e"];
  let [exact, unclear] = [0, 0];
  for (let round = 0; round < 60; round++) {
    const all = Array.from({ length: 700 + rand(900) }, (_, i) => ({ path: [D, pick(DIRS), `${pick(["x", "y", "z"])}${i}.${pick(["iso", "log", "bin"])}`].filter(Boolean).join("\\"), bytes: (1 + rand(3000)) * 2 ** 20 }));
    const inside = (f, at) => at === D || f.path.startsWith(`${at}\\`);
    const fits = (f, q) => {
      const l = q.split(";");
      const masks = l.filter((x) => !/^[<>]/.test(x));
      const [name, mb] = [f.path.split("\\").at(-1), f.bytes / 2 ** 20];
      return (!masks.length || masks.some((m) => new RegExp(`^${m.replaceAll(".", "\\.").replaceAll("*", ".*")}$`).test(name))) && l.filter((x) => /^[<>]/.test(x)).every((x) => (x[0] === ">" ? mb > parseInt(x.slice(1)) : mb < parseInt(x.slice(1))));
    };
    const sum = (l) => l.reduce((n, f) => n + f.bytes, 0);
    use({
      describe: ({ path = D }) => {
        const l = all.filter((f) => inside(f, path) || f.path === path);
        if (!l.length) throw new Error(`${path} is not in scan s1`);
        return { path, kind: "dir", files: l.length, size_on_disk: sum(l) };
      },
      find: ({ path = D, query, limit }) => {
        const l = all.filter((f) => inside(f, path) && fits(f, query));
        return { under: path, query, matching_files: l.length, matching_size_on_disk: sum(l), more: l.length > limit, results: l.slice(0, limit).map((f) => ({ path: f.path, size_on_disk: f.bytes })) };
      },
    });
    for (let k = 0; k < 8; k++) {
      const terms = Array.from({ length: 1 + rand(4) }, () => {
        const at = [D, pick(DIRS)].filter(Boolean).join("\\");
        return rand(2) ? { at } : { at, q: pick(["*.iso", "*.log", "x*", "*", ">1500mb", "<2000mb", "*.iso;>1000mb", "y*;<900mb"]) };
      });
      const files = rand(2);
      const text = (x) => `'${x.q ? `${x.q} in ${x.at}` : x.at}'`;
      const { x, error } = await one(`${files ? "files" : "size"}(${terms.map(text).join(", ")})`);
      assert.equal(error, undefined);
      const right = all.filter((f) => terms.some((y) => inside(f, y.at) && (!y.q || fits(f, y.q))));
      if (x.maybe) unclear++;
      else assert.equal(x.value, files ? right.length : sum(right), JSON.stringify(terms)), exact++;
    }
  }
  assert.ok(exact > 380, `算准 ${exact}，说不清 ${unclear}`);
  console.log(`随机 ${exact + unclear} 条：算准 ${exact}，说不清 ${unclear}`);
  use();
});

test("自己写的数也收：结果标成估的，再用它算出来的也是估的；凑出来的倍数洗不掉", async () => {
  use();
  const env = `size('${D}\\envs')`;
  const own = async (...formulas) => (await work(formulas.map((formula, i) => ({ name: "abcdefgh"[i], formula })), "s1", { now: disk.NOW })).map((r) => r.x?.own ?? r.error);
  assert.deepEqual(await own(`${env} * 0.5`, "3 GB * 9", "a + b", env, `1 - share(${env}, size('${D}'))`), [true, true, true, false, false]);
  // 只有 1、0、100：单独不算；拼出别的数就算
  assert.deepEqual(await own("1", "100", "1 + 1", "100 - 1", "1 * 1"), [false, false, true, true, false]);
  assert.deepEqual(await own("1+1+1", "a*a*a", `${env} * b`), [true, true, true]);
  // 乘出来的大小没有人量过；乘以一不算
  assert.deepEqual(await own(`${env} * 100`, `${env} * 1`, `${env} * share(size('${D}'), ${env})`, `${env} / files('${D}\\envs') * files('${D}')`), [true, false, true, true]);
  // 占比乘一百还是占比；除以有几个是平均，除以别的不是
  assert.equal(written((await one(`share(${env}, size('${D}')) * 100`)).x), "6.33%");
  const three = `'${D}\\envs', '${D}\\runs', '${D}\\models'`;
  assert.deepEqual(await own(`share(${env}, size('${D}')) * 100`, `size(${three}) / count(${three})`, `${env} / count(${three})`, `${env} / files('${D}\\envs')`), [false, false, true, false]);
  assert.match((await own(`${env} * count(1, 1, 1)`))[0], /count takes paths or filters/);
  assert.equal((await one(`count('${D}\\envs', '${D}\\envs')`)).x.value, 1);
  const { text } = await calculate({ scan_id: "s1", formulas: [{ name: "每个", formula: "3 GB" }] });
  assert.match(text, /"is":"3\.0 GB","estimate":"nobody measured this/);
  // 图上写的公式：前面算过的展开，看得出是怎么来的
  const known = new Map();
  await calculate({ scan_id: "s1", formulas: ["三 = 1+1+1", "倍 = 三*三*三", `能腾出 = ${env} * 倍`] }, { known });
  assert.equal(known.get("能腾出").how, "envs × 27");
});

test("占比也一样：同一个整体的几部分去掉重复再加；一减去它、乘一百都算得对", async () => {
  const [e, r, w, inner] = [`size('${D}\\envs')`, `size('${D}\\runs')`, `size('${D}')`, `size('${D}\\envs\\torch21')`];
  const [a, b] = [at(`${D}\\envs`) / at(D), at(`${D}\\runs`) / at(D)];
  const is = async (formula, value, flag = "") => {
    const { x, error, notes } = await one(formula);
    assert.equal(error, undefined, formula);
    assert.ok(Math.abs(x.value - value) < 1e-9, `${formula}：${x.value}，应该是 ${value}`);
    assert.deepEqual([x.share, x.own ? "own" : x.maybe ? "maybe" : ""], [true, flag], formula);
    return notes.join("; ");
  };
  assert.match(await is(`share(${e}, ${w}) + share(${e}, ${w})`, a), /is in it more than once/);
  await is(`${e} / ${w} + ${inner} / ${w}`, a);
  await is(`share(${e}, ${w}) + share(${r}, ${w}) * 100`, a + b);
  for (const f of [`1 - share(${e}, ${w})`, `100 - share(${e}, ${w}) * 100`, `100% - ${e} / ${w}`]) await is(f, 1 - a);
  await is(`1 + growth(${e}, ${r})`, a / b);
  await is(`growth(${e}, ${r}) + growth(${e}, ${r})`, a / b - 1);
  await is(`share(${e}, ${w}) + 1 + 1 + 1`, 1);
  await is(`share(${e}, ${w}) * 100 + 5`, a + 0.05, "own");
  await is(`share(${e}, ${w}) * count('${D}\\envs', '${D}\\runs')`, 2 * a, "own");
  // 不是同一个整体的：加不出什么，说明白
  assert.match(await is(`share(${e}, ${w}) + share(${r}, ${e})`, a + b / a, "maybe"), /can't be told whether/);
  // 说不清的，不管怎么来的，模型和用户都看得到一句话
  const mean = await calculate({ scan_id: "s1", formulas: [`x = avg(${e}) + ${e}`] });
  assert.match(mean.text, /it can't be told whether everything in it is counted once/);
  assert.deepEqual([mean.calc[0].maybe, mean.calc[0].said], [true, ["可能多算或少算，说不清"]]);
});

test("下一轮再用上一轮的结果：手写的两个数不当成同一处，占比还是占比", async () => {
  const { earlier } = await core("calc.js");
  const first = await calculate({ scan_id: "s1", formulas: ["甲 = 3 GB", "乙 = 5 GB", `占 = share(size('${D}\\envs'), size('${D}')) * 100`, `处 = size('${D}\\envs')`] });
  const messages = JSON.parse(JSON.stringify([{ calc: first.calc }]));
  const next = async (formula) => (await calculate({ scan_id: "s1", formulas: [`x = ${formula}`] }, { known: earlier(messages) })).calc[0];
  const [sum, rest, twice, mean] = [await next("甲 + 乙"), await next("100 - 占"), await next(`处 + size('${D}\\envs\\torch21')`), await next(`(处 + 甲) / count('${D}\\envs', '${D}\\runs')`)];
  assert.deepEqual([sum.value, sum.own], [8 * GB, true]);
  assert.ok(Math.abs(rest.value - (1 - at(`${D}\\envs`) / at(D))) < 1e-9 && rest.share && !rest.own);
  assert.equal(twice.value, at(`${D}\\envs`));
  assert.deepEqual([mean.value, mean.own], [(at(`${D}\\envs`) + 3 * GB) / 2, true]);
});

test("算式写得怪一点也认得；认不出的说清楚哪里不对", async () => {
  // 只写一处，没说要它的什么：在一个合计里只能是多大
  assert.equal(await value(`'${D}\\envs' + '${D}\\runs'`), at(`${D}\\envs`) + at(`${D}\\runs`));
  const envs = at(`${D}\\envs`);
  for (const f of [`=size('${D}\\envs')`, `SIZE("${D}\\envs")`, `size('${D.replaceAll("\\", "\\\\")}\\\\envs')`, `size('d:/ml/envs/')`, `（size('${D}\\envs')）×1`, `size('${D}\\envs') ÷ 1`]) assert.equal(await value(f), envs, f);
  for (const [f, what] of [["", /missing/], ["size(", /ends too early|ends where/], [`size('${D}`, /quote is not closed/], ["size()", /needs a path/], ["foo('x')", /there is no foo/], ["size('envs')", /write the whole path/], [`size('${D}\\没有这个')`, /There is no/], ["1 2", /left over/], [`size('${D}') $ 2`, /nothing a formula has/], ["constructor('x')", /there is no constructor/], ["__proto__ + 1", /no earlier result/]]) assert.match(await why(f), what, f);
});

test("坏算式卡不死界面，也问不了程序很多次", async () => {
  // （一条最多 600 字：整条的和四分之一长的比，慢不出平方来）
  const odd = (k) => ["(".repeat(600 * k), `${"size('*.a')+".repeat(60 * k)}1`, "-".repeat(500 * k), `'${"\\".repeat(598 * k)}`, "a".repeat(100_000 * k), `${"9".repeat(400 * k)}*${"9".repeat(190 * k)}`, `size('${"a ".repeat(290 * k)}')`];
  const all = async (k) => { for (const f of odd(k)) await one(f); };
  for (const f of odd(1)) assert.ok((await one(f)).error, f.slice(0, 30));
  assert.ok((await growth(() => all(0.25), () => all(1))) <= SQUARE);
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
  // 绕路的写法不收，也没有去问程序（有哪些扫描不算：写了另一个扫描，要知道它是哪天的）
  asked = [];
  for (const x of [`${D}\\envs\\..\\runs`, `*.iso in ${D}\\..`, "s2::/a/../b"]) assert.match(await why(`size('${x}')`), /without "\." or "\.\."/, x);
  assert.deepEqual(asked.filter(([name]) => name !== "list_scans"), []);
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
  const named = sourcesOf([tool(JSON.stringify({ folder: { path: "D:\\99 GB", size_on_disk_text: "3.0 GB" }, items: [{ name: "88%.txt", path: "D:\\77.7 GB.iso", size_on_disk_text: "1.0 GB", what: "占 66 GB 的缓存" }], stands_out: ["one file, '55 GB.iso', is 91% of it (2.7 GB)"] }))]);
  assert.deepEqual(doubtful("99 GB、88%、77.7 GB、66 GB、55 GB；3 GB、1.0 GB、91%、2.7 GB", named), { "99 GB": "unknown", "88%": "unknown", "77.7 GB": "unknown", "66 GB": "unknown", "55 GB": "unknown" });
  assert.deepEqual(said("2026 年的 9 个项目，`>1gb` 和 `D:\\77 GB\\a`，快了 3 倍，10 到 12 点。\n\n```\n88 GB\n```"), {});
});

test("界限只在说「哪些东西」时放过；说一共有多少的，照样标出来", async () => {
  const { doubtful, sourcesOf } = await core("numbers.js");
  const from = sourcesOf([{ role: "tool", ok: true, text: JSON.stringify({ query: ">900gb", matching_files: 0, results: [] }) }]);
  for (const fine of ["没有超过 900 GB 的。", "900 GB 以上的文件一个都没有。", "There are no files over 900 GB.", "No items larger than 900 GB."]) assert.deepEqual(doubtful(fine, from), {}, fine);
  for (const bad of ["垃圾超过 900 GB。", "Junk is over 900 GB.", "能腾出超过 900 GB 的空间。"]) assert.ok(doubtful(bad, from)["900 GB"], bad);
});

test("乘法两边对调，数和「估的」记号都一样（AI-83：100 写在前面洗白过）；估的怎么套都还是估的", async () => {
  use();
  const { rand, pick } = randomly(5);
  const [E, R2] = [`size('${D}\\envs')`, `size('${D}\\runs')`];
  const part = () => pick([E, R2, `max(${E}, ${R2})`, `avg(${E}, ${R2})`, `min(${E})`, `share(${E}, ${R2})`, `sum(${E}, ${R2})`, `files('${D}\\envs')`, "100", "1", "3", "0.5", "100", `growth(${E}, ${R2})`, `(${E} / ${R2})`, `count(${E.slice(5, -1)})`]);
  let [n, guessed] = [0, 0];
  for (let i = 0; i < 600; i++) {
    const [a, b] = [part(), part()];
    const [x, y] = [await one(`(${a}) * (${b})`), await one(`(${b}) * (${a})`)];
    assert.equal(!!x.error, !!y.error, `${a} * ${b}：${x.error ?? y.error}`);
    if (x.error) continue;
    n++;
    for (const k of ["own", "maybe", "share"]) assert.equal(!!x.x[k], !!y.x[k], `${a} * ${b} 的 ${k}`);
    assert.ok(Math.abs(x.x.value - y.x.value) <= 1e-9 * Math.max(1, Math.abs(x.x.value)), `${a} * ${b}`);
    if (!x.x.own) continue;
    guessed++;
    // 估的，再套一层什么都还是估的
    const f = `(${a}) * (${b})`;
    const wrap = pick([`max(${f}, ${f})`, `avg(${f})`, `min(${f}, ${f}, ${f})`, `sum(${f})`, `100 * max(${f})`, `max(100 * max(${f}))`, `0 - ${f}`]);
    const w = await one(wrap);
    if (!w.error) assert.ok(w.x.own, wrap);
  }
  assert.ok(n > 300 && guessed > 60, `${n} ${guessed}`);
});

test("零就是没有，不管是多大还是多少个：「0 减多少」说得通（真的模型这样写「不在了的」）", async () => {
  use();
  const envs = at(`${D}\\envs`);
  for (const [f, right] of [[`0 - size('${D}\\envs')`, -envs], [`size('${D}\\envs') - 0`, envs], [`0 + size('${D}\\envs') + 0`, envs], [`(0) - (size('${D}\\envs') + 0)`, -envs], [`size('${D}\\runs') + (0 - size('${D}\\envs'))`, at(`${D}\\runs`) - envs], ["0 - 5", -5], ["0 + 0", 0], ["3 GB - 0", 3 * GB]]) assert.equal(await value(f), right, f);
  const { x } = await one(`0 - size('${D}\\envs')`);
  assert.deepEqual([x.own, x.maybe, x.how], [false, false, "− envs"]);
  // 别的没有单位的数照旧不行
  assert.match((await one(`5 - size('${D}\\envs')`)).error, /can't be taken from each other/);
});

test("随机的加减（AI-71）：和拿一个个文件算的一样；列不全的过滤式算不准时说说不清，绝不悄悄算错", async () => {
  const by = randomly(23);
  const tally = { exact: 0, unclear: 0 };
  for (const many of [false, true]) {
    for (let round = 0; round < 40; round++) {
      const files = filesDisk(by, many);
      use(files.tools);
      const tree = (depth) => {
        if (!depth || !by.rand(4)) {
          const { at, query, is } = files.leaf();
          return { text: `size('${query ? `${query} in ${at}` : at}')`, is };
        }
        const [a, b, less] = [tree(depth - 1), tree(depth - 1), by.rand(2)];
        return { text: `(${a.text} ${less ? "-" : "+"} ${b.text})`, is: (less ? minus : plus)(a.is, b.is) };
      };
      for (let k = 0; k < 10; k++) {
        // （隔几条就来一条：减掉一处，放回里面的一处，再减一个过滤式）
        const back = () => {
          const q = by.pick(FILTERS);
          const at = (p, query) => new Set(files.under(p).filter((f) => !query || files.fits(f, query)));
          const steps = [["-", `${ROOT}\\a`], ["+", `${ROOT}\\a\\b`], ["-", ROOT, q]].map(([sign, p, query]) => ({ sign, text: `size('${query ? `${query} in ${p}` : p}')`, is: { R: at(p, query), N: new Set(), O: new Set() } }));
          return steps.reduce((x, y) => ({ text: `${x.text} ${y.sign} ${y.text}`, is: (y.sign === "-" ? minus : plus)(x.is, y.is) }), { text: `size('${ROOT}')`, is: { R: at(ROOT), N: new Set(), O: new Set() } });
        };
        const { text, is } = k % 5 === 4 ? back() : tree(1 + by.rand(3));
        const { x, error } = await one(text);
        if (/not in scan|There is no/.test(error ?? "")) continue;
        assert.equal(error, undefined, text);
        if (x.maybe) tally.unclear++;
        else assert.ok(Math.abs(x.value - worth(is)) < 1, `${text.replaceAll(ROOT, "~")}：${x.value / GB}，应该是 ${worth(is) / GB}`), tally.exact++;
      }
    }
  }
  console.log(`随机加减：算准 ${tally.exact}，说不清 ${tally.unclear}`);
  assert.ok(tally.exact > 5 * tally.unclear, JSON.stringify(tally));
  use();
});
