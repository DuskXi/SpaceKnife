// What is signed when the official plugins are published (tools/plugins/catalog.mjs), and that its
// workflow and the program mean the same places and the same key.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { advise, compare, merge, missing, PLACES, published } from "../plugins/catalog.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const SHA = "c".repeat(40);
const made = (id, version, fingerprint = version, more = {}) => ({ listing: { id, name: id, ...more }, release: { version, fingerprint, sha256: "ab".repeat(32), permissions: [], path: `/w/${id}` } });
const out = (id, ...versions) => ({ id, name: id, versions: versions.map((v) => ({ version: v, fingerprint: v, commit: "a".repeat(40), file: `packages/${id}/${v}.skplugin` })) });

test("versions are in the order programs have them in", () => {
  const order = ["0.9.0-alpha", "0.9.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0", "1.0.2-rc.1", "1.0.2", "1.0.10", "1.10.0"];
  for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) assert.equal(Math.sign(compare(a, b)), Math.sign(i - j), `${a} ${b}`);
  assert.throws(() => compare("1.0", "1.0.0"));
});

test("a new version goes in front of those that are out", () => {
  const { plugins, fresh, notes } = merge([out("x.b", "1.0.0")], [made("x.b", "1.1.0", "f", { name: "B" }), made("x.a", "0.1.0")], [], SHA);
  assert.deepEqual(plugins.map((p) => [p.id, p.name, p.versions.map((v) => v.version)]), [["x.a", "x.a", ["0.1.0"]], ["x.b", "B", ["1.1.0", "1.0.0"]]]);
  assert.deepEqual(plugins[1].versions[0], { version: "1.1.0", fingerprint: "f", sha256: "ab".repeat(32), permissions: [], commit: SHA, file: "packages/x.b/1.1.0-abababababababab.skplugin" });
  assert.deepEqual(fresh.map((f) => f.id), ["x.b", "x.a"]);
  assert.deepEqual(notes, []);
});

test("without a new version nothing changes, and it is said when the files did", () => {
  const old = [out("x.a", "1.0.0")];
  const same = merge(old, [made("x.a", "1.0.0", "1.0.0", { name: "another" })], [], SHA);
  assert.deepEqual([same.plugins, same.fresh, same.notes], [old, [], []]);
  const other = merge(old, [made("x.a", "1.0.0", "other")], [], SHA);
  assert.deepEqual([other.plugins, other.fresh], [old, []]);
  assert.match(other.notes[0], /x\.a: its files changed, but its version is 1\.0\.0 still/);
  assert.throws(() => merge(old, [made("x.a", "0.9.0")], [], SHA), /older than 1\.0\.0/);
  // a plugin whose source is gone stays
  assert.deepEqual(merge(old, [], [], SHA).plugins, old);
});

test("only what plugins/unlisted.toml names goes, and doesn't come back", () => {
  const old = [out("x.a", "1.1.0", "1.0.0"), out("x.b", "1.0.0")];
  const no = [{ id: "x.a", version: "1.0.0" }, { id: "x.b", version: "1.0.0" }];
  const { plugins } = merge(old, [made("x.b", "1.0.0")], no, SHA);
  assert.deepEqual(plugins.map((p) => [p.id, p.versions.map((v) => v.version)]), [["x.a", ["1.1.0"]]]);
  assert.deepEqual(missing(old, plugins, no), []);
  assert.deepEqual(missing(old, plugins, no.slice(1)), ["x.a 1.0.0"]);
  const changed = structuredClone(old);
  changed[0].versions[0].sha256 = "other";
  assert.deepEqual(missing(old, changed, []), ["x.a 1.1.0"]);
  assert.throws(() => merge(old, [made("x.c", "1.0.0")], [{ id: "x.c", version: "1.0.0" }], SHA), /never out/);
});

test("an advisory can be taken back, not taken away", () => {
  const old = [{ entry: 1 }, { entry: 2 }];
  assert.equal(advise(old, [{ entry: 2 }, { entry: 1, withdrawn: true }, { entry: 3 }]).length, 3);
  assert.throws(() => advise(old, [{ entry: 1 }, { entry: 3 }]), /lost 2/);
  assert.throws(() => advise([], [{ entry: 1 }, { entry: 1 }]), /two entries with the number 1/);
});

test("an outage is not taken for nothing", async () => {
  const web = (answers) => async (url) => {
    const a = answers[url.split("/")[2]];
    if (a === undefined) throw new Error("no connection");
    return { ok: a === 200, status: a, arrayBuffer: async () => new TextEncoder().encode("x").buffer };
  };
  const at = ["https://one", "https://two"];
  const get = (answers, first) => published(at, "p", first, web({ one: answers[0], two: answers[1] }));
  assert.equal((await get([200, 200], false)).length, 2);
  assert.equal((await get([undefined, 200], false)).length, 1);
  await assert.rejects(get([404, 404], false), /none of the places/);
  await assert.rejects(get([503, undefined], false), /none of the places/);
  assert.deepEqual(await get([404, 404], true), []);
  await assert.rejects(get([404, 503], true), /isn't sure/);
  await assert.rejects(get([undefined, 404], true), /isn't sure/);
  await assert.rejects(get([404, 200], true), /not the first time/);
});

/** Whether 32 bytes are a point of Ed25519's curve, in the part that keys are in (RFC 8032, 5.1.3). */
function goodPoint(raw) {
  const p = 2n ** 255n - 19n;
  const mod = (a) => ((a % p) + p) % p;
  const pow = (b, e) => {
    let r = 1n;
    for (b = mod(b); e; e >>= 1n, b = mod(b * b)) if (e & 1n) r = mod(r * b);
    return r;
  };
  const d = mod(-121665n * pow(121666n, p - 2n));
  const all = BigInt(`0x${Buffer.from(raw).reverse().toString("hex")}`);
  const y = all & (2n ** 255n - 1n);
  const xx = mod((y * y - 1n) * pow(d * y * y + 1n, p - 2n));
  let x = pow(xx, (p + 3n) / 8n);
  if (mod(x * x) !== xx) x = mod(x * pow(2n, (p - 1n) / 4n));
  if (y >= p || mod(x * x) !== xx) return false;
  if ((x & 1n) !== all >> 255n) x = mod(-x);
  const add = ([a, b], [c, e]) => {
    const k = mod(d * a * c * b * e);
    return [mod((a * e + b * c) * pow(1n + k, p - 2n)), mod((b * e + a * c) * pow(1n - k, p - 2n))];
  };
  let [sum, point] = [[0n, 1n], [x, y]];
  for (let n = 2n ** 252n + 27742317777372353535851937790883648493n; n; n >>= 1n, point = add(point, point)) if (n & 1n) sum = add(sum, point);
  return y !== 1n && sum[0] === 0n && sum[1] === 1n;
}

test("a key is told from 32 bytes that are none", () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  assert.ok(goodPoint(publicKey.export({ format: "der", type: "spki" }).subarray(12)));
  for (const y of [0, 1, 2]) assert.ok(!goodPoint(Buffer.from([y, ...Array(31).fill(0)])), String(y)); // of order 4, of order 1, none
});

test("the workflow and the program mean the same places and the same key", () => {
  const flow = read(".github/workflows/plugins.yml");
  const shelf = read("crates/sk-server/src/plugins/shelf.rs");
  for (const place of PLACES) assert.ok(shelf.includes(`"${place}"`), place);
  assert.equal(/^ {2}PLACES: (.*)$/m.exec(flow)[1], PLACES.join(" "));
  const signed = read("crates/sk-core/src/plugins/signed.rs");
  const keysOf = (text) => [...text.matchAll(/name: "([^"]+)",\s*public: \[([^\]]+)\]/g)].map(([, name, all]) => [name, Buffer.from(all.split(",").map((x) => x.trim()).filter(Boolean).map(Number))]);
  const from = signed.slice(signed.indexOf("pub const OURS"));
  const ours = keysOf(from.slice(0, from.indexOf("};")));
  const key = /^ {2}PUBLIC_KEY: "(.*)"$/m.exec(flow)[1];
  assert.deepEqual(ours.map(([name]) => name), ["official-1", "official-2"]);
  assert.match(from, /^[^;]*official: Some\(Pair \{\s*used: Key \{\s*name: "official-1"[^;]*spare: Key \{\s*name: "official-2"[^;]*listed: None,\s*\};/);
  assert.equal(/^ {2}KEY_NAME: (.*)$/m.exec(flow)[1], ours[0][0]);
  assert.equal(key, Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), ours[0][1]]).toString("base64"));
  // four keys, and nobody can make up the private half of ours: those of the try-out are everybody's
  const everybodys = keysOf(read("crates/sk-server/src/plugins/tryout.rs"));
  assert.equal(everybodys.length, 2);
  assert.equal(new Set([...ours, ...everybodys].map(([, raw]) => raw.toString("hex"))).size, 4);
  for (const [name, raw] of ours) assert.ok(raw.length === 32 && goodPoint(raw), name);
});

test("the workflow keeps what it is meant to keep apart", () => {
  const flow = read(".github/workflows/plugins.yml");
  // everything from elsewhere at a fixed commit
  const uses = [...flow.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length && uses.every((u) => /^actions\/[a-z-]+@[0-9a-f]{40}$/.test(u)), uses.join("\n"));
  const job = (name) => flow.split(/\n {2}(?=[a-z]+:\n)/).find((x) => x.startsWith(`${name}:\n`));
  for (const name of ["pack", "explain", "publish"]) assert.ok(!job(name).includes("secrets."), name);
  for (const name of ["explain", "sign", "publish"]) assert.ok(!/actions\/checkout|cargo|npm|node /.test(job(name)), name);
  assert.match(job("sign"), /environment: plugin-signing/);
  assert.equal(flow.split("contents: write").length, 2);
  assert.match(job("publish"), /contents: write/);
  // what comes from outside goes in by the environment, never into the script's text
  for (const run of flow.split(/\n\s+run: /).slice(1)) assert.ok(!run.split(/\n {6}- |\n {2}[a-z]+:\n/)[0].includes("${{"), run.slice(0, 200));
  for (const no of ["pull_request_target", "workflow_run", "--force"]) assert.ok(!flow.replace(/#.*$/gm, "").includes(no), no);
});

test("a change of plugins alone runs their checks, and none of the program's", { skip: process.platform === "win32" && "bash" }, () => {
  const areas = (...paths) => {
    const r = spawnSync("bash", [new URL("../../.github/scripts/ci-areas.sh", import.meta.url).pathname], { input: paths.join("\n") + "\n", encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split("\n").filter((l) => l.endsWith("=true")).map((l) => l.split("=")[0]).join(" ");
  };
  assert.equal(areas("plugins/spaceknife.a/plugin.toml", "tests/plugins/a/core.test.mjs", "docs/plugin-a.md"), "plugins");
  assert.equal(areas("plugins/advisories.toml"), "plugins");
  assert.equal(areas("tests/plugins/isolation/run.mjs"), "");
  assert.equal(areas("plugins/spaceknife.a/web/a.js", "crates/sk-store/src/lib.rs"), "rust plugins");
  assert.equal(areas("plugins/spaceknife.a/web/a.js", "apps/desktop/app/app.vue"), "desktop plugins");
  assert.equal(areas("apps/desktop/pnpm-lock.yaml"), "desktop plugins"); // happy-dom, for the pages' tests
  assert.equal(areas("crates/sk-core/src/plugins/manifest.rs"), "rust plugins");
  assert.equal(areas("tools/plugins/catalog.mjs"), "rust desktop electron plugins site");
  assert.equal(areas("docs/plugins.md"), "");
  // the website goes online with a release only: what breaks it has to show here
  assert.equal(areas("site/src/pages/index.astro", "docs/images/filter.png"), "site");
  assert.equal(areas(".github/workflows/pages.yml"), "site");
  assert.equal(areas("site/src/content/docs/docs/settings.md"), "desktop site"); // the help pages in the program
});
