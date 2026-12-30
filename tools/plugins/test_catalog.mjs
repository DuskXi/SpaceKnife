// A folder with a signed catalog of official plugins, for a program built to try them out
// (crates/sk-server/src/plugins/tryout.rs, the cargo feature `test-catalog`):
//
//   node tools/plugins/test_catalog.mjs --cli <spaceknife-cli> --out <folder> [--next] plugins/spaceknife.a …
//
// Then start the program with SPACEKNIFE_TRYOUT_CATALOG=<folder> and a SPACEKNIFE_HOME of its own.
// Each plugin is there in the version it says; run it again with --next, and there is a newer one of
// each as well (the last number one higher, the same content), to see an update offered, taken and
// taken back. A plugin for a later SpaceKnife than the one at --cli (while that is being made) is taken
// as one for it.
//
// The key signs nothing that counts: anybody can make it from the words below, and no release has the
// other half (tools/package_checks.mjs).
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { cli: { type: "string" }, out: { type: "string" }, next: { type: "boolean", default: false } } });
if (!o.cli || !o.out || !positionals.length) {
  console.error("usage: node tools/plugins/test_catalog.mjs --cli <spaceknife-cli> --out <folder> [--next] <plugin folder> …");
  process.exit(2);
}

const seed = createHash("sha256").update("SpaceKnife test catalog key 84").digest();
const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });

const out = resolve(o.out);
const read = (name) => (existsSync(join(out, name)) ? JSON.parse(JSON.parse(readFileSync(join(out, name), "utf8")).signed) : null);
function put(name, paper, content) {
  const signed = JSON.stringify(content);
  const sig = sign(null, Buffer.from(`SpaceKnife plugins\n${paper}\n${signed}`), key).toString("base64");
  mkdirSync(dirname(join(out, name)), { recursive: true });
  writeFileSync(join(out, name), JSON.stringify({ signed, signatures: [{ key: "tryout-1", sig }] }));
}

/** What the program itself says of a plugin's folder, with its package at `to`. */
function pack(folder, to) {
  mkdirSync(to, { recursive: true });
  return JSON.parse(execFileSync(resolve(o.cli), ["plugin", "pack", "--official", "--json", "--out", to, folder], { encoding: "utf8" }));
}

const here = /\d+\.\d+\.\d+/.exec(execFileSync(resolve(o.cli), ["--version"], { encoding: "utf8" }))[0];
const newer = (v, than) => v.localeCompare(than, "en", { numeric: true }) > 0;
const work = mkdtempSync(join(tmpdir(), "sk-catalog-"));
const old = read("v1/official.json");
const plugins = [];
try {
  for (const from of positionals) {
    const folder = join(work, basename(resolve(from)));
    cpSync(from, folder, { recursive: true });
    const manifest = join(folder, "plugin.toml");
    let text = readFileSync(manifest, "utf8").replace(/^host\s*=\s*">=\s*(\d+\.\d+\.\d+)"/m, (all, v) => (newer(v, here) ? `host = ">=${here}"` : all));
    if (o.next) text = text.replace(/^version\s*=\s*"(\d+)\.(\d+)\.(\d+)"/m, (_, a, b, c) => `version = "${a}.${b}.${Number(c) + 1}"`);
    writeFileSync(manifest, text);
    const { listing, release } = pack(folder, join(work, "packed"));
    const bytes = readFileSync(release.path);
    const file = `packages/${listing.id}/${release.version}-${release.sha256.slice(0, 16)}.skplugin`;
    mkdirSync(dirname(join(out, file)), { recursive: true });
    writeFileSync(join(out, file), bytes);
    const { path: _, ...facts } = release;
    const before = old?.plugins.find((p) => p.id === listing.id)?.versions.filter((v) => v.version !== release.version) ?? [];
    plugins.push({ ...listing, versions: [{ ...facts, commit: "0".repeat(40), file }, ...before] });
    console.log(`${listing.id} ${[release.version, ...before.map((v) => v.version)].join(", ")}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
const generated = new Date().toISOString().replace(/\.\d+Z$/, "Z");
put("v1/official.json", "official", { format: 1, serial: (old?.serial ?? 0) + 1, generated, plugins });
put("advisories.json", "advisories", { serial: (read("advisories.json")?.serial ?? 0) + 1, generated, advisories: [] });
console.log(`signed for trying out: ${out}`);
