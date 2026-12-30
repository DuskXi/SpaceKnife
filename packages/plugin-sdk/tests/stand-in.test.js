// The stand-in for tests: it is the program's v1.js that the page has, and it refuses what the program
// refuses.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { csv, size, survey, teller } from "../index.js";
import { standIn } from "../testing.js";
import { fromHere, spaceknife } from "../vite.js";

// as much of a page as v1.js touches
Object.assign(globalThis, { document: { documentElement: { dataset: {} }, readyState: "complete", hasFocus: () => false }, requestAnimationFrame: (f) => setTimeout(f, 0), addEventListener() {}, removeEventListener() {} });
let open = [];
const stand = (options) => {
  const s = standIn(options);
  open.push(s);
  return s;
};
afterEach(() => open.splice(0).forEach((s) => s.close()));
const soon = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const code = (c) => (e) => e.name === "SkError" && e.code === c;

test("answers, and errors that say what is missing", async () => {
  const { sk, called, deny } = stand({ permissions: ["scan.read"], answers: { list_children: ({ limit }) => ({ items: [], total: limit }) } });
  assert.deepEqual(await sk.tools.call("list_children", { scan_id: "s", limit: 3 }), { items: [], total: 3 });
  assert.deepEqual(called("list_children"), [{ tool: "list_children", args: { scan_id: "s", limit: 3 } }]);
  await assert.rejects(sk.tools.call("find", { scan_id: "s", query: "*" }), /no answer for find/);
  await assert.rejects(sk.tools.call("list_snapshots"), code("PERMISSION_DENIED"));
  await assert.rejects(sk.tools.call("nonsense"), code("UNKNOWN"));
  await assert.rejects(sk.files.save({ name: "a", text: "b" }), code("PERMISSION_DENIED"));
  assert.equal((await sk.context()).scan.scan_id, "scan-1");
  deny("scan.read");
  assert.equal((await sk.context()).scan, null);
  await assert.rejects(sk.tools.call("list_children", { scan_id: "s" }), code("PERMISSION_DENIED"));
});

test("a call that is given up ends at the other end as well", async () => {
  let ended = false;
  const { sk } = stand({ permissions: ["scan.read"], answers: { find: (_, signal) => new Promise((_, no) => signal.addEventListener("abort", () => ((ended = true), no(new Error("over"))))) } });
  const stop = new AbortController();
  const call = sk.tools.call("find", { scan_id: "s", query: "*" }, { signal: stop.signal });
  await soon();
  stop.abort();
  await assert.rejects(call, { name: "AbortError" });
  await soon();
  assert.ok(ended);
});

test("settings, the store, files, commands", async () => {
  const s = stand({ permissions: ["files.save"], settings: { unit: "gb" }, store: { a: 1 } });
  const heard = [];
  s.sk.on("settings", (x) => heard.push(x.unit));
  s.sk.on("command", (x) => heard.push(x.id));
  await soon();
  s.set("unit", "mb");
  s.command("go");
  await soon();
  assert.deepEqual(heard, ["gb", "mb", "go"]);
  await s.sk.store.set("b", [2]);
  assert.deepEqual([await s.sk.store.get("a"), await s.sk.store.get("b"), await s.sk.store.get("c")], [1, [2], undefined]);
  assert.equal(await s.sk.files.save({ name: "r.txt", text: "x" }), true);
  assert.deepEqual(s.happened.at(-1), { file: { name: "r.txt", text: "x" } });
});

test("teller: what the page works on is told, and is over however it ends", async () => {
  const s = stand();
  const { during } = teller(s.sk);
  await assert.rejects(during({ text: "Adding up", stop: true }, ({ signal, say }) => new Promise((_, no) => (say({ done: 1, total: 2 }), signal.addEventListener("abort", () => no(new Error("stopped"))), setTimeout(s.stop, 150)))), /stopped/);
  await soon(250);
  const told = s.happened.filter((h) => "busy" in h).map((h) => h.busy && [h.busy.text, h.busy.done]);
  assert.deepEqual(told.at(-1), null);
  assert.ok(told.some((x) => x?.[1] === 1), JSON.stringify(told));
});

test("survey: every page, until there is no next", async () => {
  const page = (rows, next) => ({ items: 3, next, tables: { t: { rows: rows.map((path) => ({ path })), total: 3, more: !!next } } });
  const { sk, called } = stand({ permissions: ["scan.read"], answers: { survey: ({ next }) => (next === "2" ? page(["c"], null) : page(["a", "b"], "2")) } });
  const all = await survey(sk, { scan_id: "s", sets: { x: { name: ["x"] } }, tables: { t: { of: "x" } } });
  assert.deepEqual(all.tables.t.rows.map((r) => r.path), ["a", "b", "c"]);
  assert.equal(all.tables.t.more, false);
  assert.equal(called("survey").length, 2);
});

test("size: as crates/sk-core/src/fmt.rs writes it", () => {
  const MB = 1024 ** 2;
  for (const [bytes, text] of [[0, "0 B"], [1023, "1023 B"], [1024, "1.0 KB"], [1.25 * MB, "1.2 MB"], [1.75 * MB, "1.8 MB"], [99.96 * MB, "100.0 MB"], [100.5 * MB, "100 MB"], [101.5 * MB, "102 MB"], [-2048, "-2.0 KB"], [574 * 1024 * MB, "574 GB"], [3000 * 1024 ** 5, "3000 PB"]]) assert.equal(size(bytes, { base: 1024 }), text, String(bytes));
  assert.equal(size(1_500_000, { base: 1000 }), "1.5 MB");
  assert.deepEqual([1536, 1536].map(size), Array(2).fill(size(1536)));
});

test("csv: a table, and no name of a file is a formula wherever the rows are split", () => {
  assert.equal(csv([["path", "bytes"], ['C:\\a, "b"', -5], [null, undefined], ["a;b", 1.5]]), '\ufeffpath,bytes\r\n"C:\\a, ""b""",-5\r\n,\r\na;b,1.5\r\n');
  assert.equal(csv([["=1+1", "+1.0 GB", "a;=1"]]), "\ufeff'=1+1,'+1.0 GB,a;'=1\r\n");
  // as Excel reads: quotes count only at the start of a cell
  const cells = (table, sign) => {
    const all = [""];
    let quoted = false;
    for (let i = 0; i < table.length; i++) {
      const c = table[i];
      if (quoted) {
        if (c !== '"') all[all.length - 1] += c;
        else if (table[i + 1] === '"') all[all.length - 1] += table[i++];
        else quoted = false;
      } else if (c === sign || c === "\r" || c === "\n") all.push("");
      else if (c === '"' && !all.at(-1)) quoted = true;
      else all[all.length - 1] += c;
    }
    return all;
  };
  for (const name of ["=1", " @a", "\t=1", "＝1", "a;=1+1;b", "a; =1", 'a;"=1"', "a;\t-1", "/a\n=1+1", '/a";+1', "/a, =1", "a\r\n@b", ";=1", '";=1'])
    for (const row of [[name, "x", name], ["x", name], [name, 1, 2]])
      for (const sign of [",", ";", "\t"]) assert.deepEqual(cells(csv([row, row]).slice(1), sign).filter((c) => /^\s*[=+\-@＝＋－＠]/.test(c)), [], `${JSON.stringify(row)} split at ${JSON.stringify(sign)}`);
});

test("the preview: with the user's own scans it answers this computer only", async () => {
  assert.deepEqual(["127.0.0.1", "127.8.0.1", "::1", "::ffff:127.0.0.1"].map(fromHere), [true, true, true, true]);
  assert.deepEqual(["192.168.1.5", "::ffff:192.168.1.5", "fe80::1", "10.0.0.127", "", undefined].map((a) => fromHere(a)), Array(6).fill(false));
  const ask = (data, url, address) => {
    let answer;
    const plugin = spaceknife({ data });
    plugin.configResolved({ root: ".", command: "serve", build: { outDir: "dist" } });
    plugin.configureServer({ watcher: { add() {}, on() {} }, middlewares: { use: (f) => (answer = f) } });
    const said = {};
    const r = { writeHead: (status) => ((said.status = status), r), end: () => r, setHeader() {}, once() {} };
    answer({ url, method: "GET", headers: {}, socket: { remoteAddress: address } }, r, () => (said.status = "next"));
    return said.status;
  };
  for (const url of ["/__sk/", "/__sk/tool", "/__sk/plugin.json", "/__sk"]) assert.equal(ask("mine", url, "192.168.1.5"), 403, url);
  assert.equal(ask("mine", "/__sk/", "::1"), 200);
  assert.equal(ask("sample", "/__sk/", "192.168.1.5"), 200);
  assert.equal(ask("mine", "/src/main.ts", "192.168.1.5"), "next");
});
