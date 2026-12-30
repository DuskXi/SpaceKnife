// What the isolation tests of the plugins (tests/plugins/isolation) say of themselves: nothing is left
// out without a word, and the parts they compare pictures with. The tests themselves need the real
// program.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CANNOT, MUTE } from "../../tests/plugins/isolation/cannot.mjs";
import { fromPng, Picture, screen } from "../../tests/plugins/isolation/image.mjs";
import { EDITS, edited, keep, putBack } from "../../tests/plugins/isolation/inspectable.mjs";
import { Report } from "../../tests/plugins/isolation/report.mjs";

const quiet = { log: () => undefined, ci: true };

test("only when everything was done it says so", async () => {
  const r = new Report({}, quiet);
  await r.group("a", async () => r.fine("a：好"));
  assert.deepEqual(r.finish(), { ok: true, text: "全部通过，1 项" });
});

test("what can't be done is counted, named, and no failure", async () => {
  const r = new Report({ b: "没有鼠标", "a：拖": "拖不了", "c：看机器": { why: "有时不行", sometimes: true } }, quiet);
  assert.equal(r.given("b"), true);
  assert.equal(r.given("a"), false);
  await r.group("a", async () => (r.fine("a：好"), r.skip("a：拖")));
  await r.group("c", async () => r.fine("c：这次行"));
  assert.deepEqual(r.finish(), { ok: true, text: "过 2 项，跳过 1 组：b，跳过 1 项：a：拖" });
});

test("what isn't on the list fails, and so does a group without a word, or a list that is out of date", async () => {
  const r = new Report({ "a：拖": "拖不了" }, quiet);
  await r.group("a", async () => r.fine("a：好，也拖了"));
  await r.group("b", async () => r.skip("b", "没有调试口"));
  await r.group("c", async () => undefined);
  await r.group("d", async () => assert.fail("坏了"));
  const { ok, text } = r.finish();
  assert.equal(ok, false);
  assert.match(text, /^4 项没过，过 1 项，跳过 1 组：b$/);
  assert.deepEqual(r.problems.map((p) => p.split("：")[0]), ["b", "c", "d", "a"]);
});

test("--partial only says it, but not on CI", async () => {
  for (const ci of [false, true]) {
    const r = new Report({}, { log: () => undefined, partial: true, ci });
    await r.group("a", async () => r.skip("a：看", "没有调试口"));
    assert.equal(r.finish().ok, !ci);
  }
});

test("every entry of the list has a reason and names a group there is", async () => {
  const { readFileSync } = await import("node:fs");
  const run = readFileSync(new URL("../../tests/plugins/isolation/run.mjs", import.meta.url), "utf8");
  const groups = /only: \{ type: "string", default: "([^"]+)"/.exec(run)[1].split(",");
  assert.deepEqual(Object.keys(CANNOT).sort(), ["electron-linux", "electron-win32", "tauri-darwin", "tauri-linux", "tauri-win32"]);
  for (const list of Object.values(CANNOT))
    for (const [what, why] of Object.entries(list)) {
      assert.ok(groups.includes(what.split("：")[0]), what);
      assert.ok((why.why ?? why).length > 8, what);
      // (an item that no code leaves out would never be missed)
      if (what.includes("：")) assert.ok(run.includes(`skip("${what}"`), what);
    }
});

test("what is only done on CI isn't let off there", async () => {
  const kept = { CI: process.env.CI, SKP_LAN: process.env.SKP_LAN };
  const lists = async (CI, SKP_LAN) => {
    Object.assign(process.env, { CI, SKP_LAN });
    return (await import(`../../tests/plugins/isolation/cannot.mjs?on=${CI}${SKP_LAN}`)).CANNOT;
  };
  try {
    for (const [on, all] of [[false, await lists("", "")], [true, await lists("1", "1")]])
      for (const [shell, list] of Object.entries(all)) {
        const groups = ["clip", "lan", ...(shell === "tauri-darwin" ? ["touch", "clipopen", "clipjs", "clipnative", "lanhosts"] : [])];
        assert.deepEqual(groups.map((g) => g in list), groups.map(() => !on), `${shell}, on CI: ${on}`);
      }
  } finally {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("what makes no sound without walls either is a probe there is, and named once", () => {
  const probes = ["probe.js", "nav.js"].map((f) => readFileSync(new URL(`../../tests/plugins/isolation/plugin/${f}`, import.meta.url), "utf8")).join("\n");
  for (const [system, more] of Object.entries(MUTE)) {
    const all = system === "all" ? more : [...MUTE.all, ...more];
    assert.equal(new Set(all).size, all.length, system);
    for (const id of more) assert.ok(probes.includes(`"${id}"`), id);
  }
});

test("the program that lets the pages be looked into can be made of the sources as they are", () => {
  for (const edits of Object.values(EDITS)) for (const [name, from, to] of edits) assert.ok(edited(name, from, to).includes(to), name);
});

// Someone who may start programs as the user could look into SpaceKnife's pages, also when it runs as an
// administrator, if that were ever in a release.
test("nothing of that program was left in the sources", () => {
  const src = new URL("../../apps/desktop/src-tauri/src/", import.meta.url);
  const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".rs"));
  assert.ok(files.length > 10);
  let asked = 0;
  for (const f of files) {
    const text = readFileSync(new URL(f.replaceAll("\\", "/"), src), "utf8");
    assert.ok(!text.includes("SK_TEST_"), `${f}: node tests/plugins/isolation/inspectable.mjs --back`);
    for (const [, on] of text.matchAll(/\bwith_devtools\(([^)]*)\)/g)) (assert.equal(on, "false", f), asked++);
    assert.doesNotMatch(text, /\.devtools\(/, f);
  }
  assert.ok(asked > 0);
});

test("what a build that was stopped has left behind is put back, and nothing that was changed since", () => {
  const dir = mkdtempSync(join(tmpdir(), "sk-inspectable-"));
  try {
    const [a, b, kept] = ["a.rs", "b.rs", "kept/x.json"].map((f) => join(dir, f));
    assert.deepEqual(putBack(kept), []);
    keep([[a, Buffer.from("a\r\n"), "a!\n"], [b, Buffer.from("b\n"), "b!\n"]], kept);
    writeFileSync(a, "a!\n");
    writeFileSync(b, "b, by somebody else\n");
    assert.deepEqual(putBack(kept), [a]);
    assert.deepEqual([readFileSync(a, "utf8"), readFileSync(b, "utf8"), existsSync(kept)], ["a\r\n", "b, by somebody else\n", false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pictures: one that a browser wrote, and the screen of Xvfb", () => {
  const p = new Picture(3, 2, Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255]));
  assert.deepEqual(fromPng(p.png()), p);
  assert.equal(p.differs(p, [0, 0, 3, 2]), 0);
  assert.equal(p.differs(new Picture(3, 2, Buffer.alloc(24)), [0, 0, 3, 2]) > 0, true);
  assert.equal(p.differs(p, [9, 9, 3, 2]), Infinity, "nothing there is not the same");
  // the head of an XWD file, two colors in its table, then blue, green, red and a spare byte of each point
  const dir = mkdtempSync(join(tmpdir(), "sk-screen-"));
  try {
    const head = Buffer.alloc(104);
    for (const [at, value] of [[0, 104], [4, 2], [5, 1], [7, 0], [11, 32], [12, 8], [19, 2]]) head.writeUInt32BE(value, at * 4);
    writeFileSync(join(dir, "Xvfb_screen0"), Buffer.concat([head, Buffer.alloc(24), Buffer.from([3, 2, 1, 0, 30, 20, 10, 0])]));
    process.env.SKP_SCREEN = dir;
    const s = screen();
    assert.deepEqual([s.width, s.height, [...s.points([0, 0, 2, 1], 1)]], [2, 1, [[1, 2, 3], [10, 20, 30]]]);
    process.env.SKP_SCREEN = join(dir, "none");
    assert.equal(screen(), null);
  } finally {
    delete process.env.SKP_SCREEN;
    rmSync(dir, { recursive: true });
  }
});
