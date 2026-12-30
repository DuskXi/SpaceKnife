// What is signed when the official plugins are published (tools/plugins/catalog.mjs), and that its
// workflow and the program mean the same places and the same key.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

test("the workflow and the program mean the same places and the same key", () => {
  const flow = read(".github/workflows/plugins.yml");
  const shelf = read("crates/sk-server/src/plugins/shelf.rs");
  for (const place of PLACES) assert.ok(shelf.includes(`"${place}"`), place);
  assert.equal(/^ {2}PLACES: (.*)$/m.exec(flow)[1], PLACES.join(" "));
  const signed = read("crates/sk-core/src/plugins/signed.rs");
  const ours = signed.slice(signed.indexOf("pub const OURS"));
  const key = /^ {2}PUBLIC_KEY: "(.*)"$/m.exec(flow)[1];
  const numbers = /official: Some\(Pair \{\s*used: Key \{\s*name: "([^"]+)",\s*public: \[([^\]]+)\]/.exec(ours.slice(0, ours.indexOf("};")));
  if (!numbers) return assert.equal(key, "", "the program has no official key yet");
  assert.equal(/^ {2}KEY_NAME: (.*)$/m.exec(flow)[1], numbers[1]);
  const raw = Buffer.from(numbers[2].split(",").map((x) => x.trim()).filter(Boolean).map(Number));
  assert.equal(key, Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]).toString("base64"));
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
