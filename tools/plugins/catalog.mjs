// What is to be signed when the official plugins are published (docs/plugins.md, section 8.6): the new
// text of the catalog and of the advisories, and the packages that aren't out yet. The first job of
// .github/workflows/plugins.yml runs it; it comes near no key.
//
//   node tools/plugins/catalog.mjs --cli <spaceknife-cli> --out <folder> --commit <sha> [--first]
//        [--place <address> …]
//
// What is out now is read from every place programs read it from, and taken only with a good signature:
// somebody who can write there but can't sign could else put a line of their own into it, for the next
// ordinary run to sign. Nothing that was out may be missing afterwards, but for what
// plugins/unlisted.toml names.
//
//   <out>/sign/official.txt, advisories.txt   what is signed, to the byte; only those that changed
//   <out>/packages/<id>/<version>-<sha256>.skplugin
//   <out>/notes.txt                           what a person should know (a changed plugin without a new version)
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

/** Where programs look (crates/sk-server/src/plugins/shelf.rs; a test holds them together). */
export const PLACES = ["https://dl.spaceknife.kaltsit.dev/plugins", "https://raw.githubusercontent.com/DuskXi/SpaceKnife/plugin-catalog"];
export const PAPERS = { official: "v1/official.json", advisories: "advisories.json" };

const parts = (v) => {
  const [, a, b, c, pre] = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]*))?/.exec(v) ?? [];
  if (a === undefined) throw new Error(`${v} is not a version`);
  return [[+a, +b, +c], pre?.split(".")];
};
/** Which version is newer, as programs compare them (semver). */
export function compare(x, y) {
  const [[a, p], [b, q]] = [parts(x), parts(y)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  if (!p || !q) return p ? -1 : q ? 1 : 0;
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const [s, t] = [p[i], q[i]];
    if (s === undefined || t === undefined) return s === undefined ? -1 : 1;
    if (s === t) continue;
    const [m, n] = [/^\d+$/.test(s), /^\d+$/.test(t)];
    return m && n ? s - t : m ? -1 : n ? 1 : s < t ? -1 : 1;
  }
  return 0;
}

/** The catalog's plugins with what is new. `old`: those that are out; `packed`: what `plugin pack
 *  --json` says of each folder; `unlisted`: `{ id, version }` of those that are offered no more. */
export function merge(old, packed, unlisted, commit) {
  const notes = [];
  const fresh = [];
  const gone = (id, version) => unlisted.some((u) => u.id === id && u.version === version);
  for (const u of unlisted) {
    const there = old.find((p) => p.id === u.id)?.versions.some((v) => v.version === u.version);
    if (!there && packed.some((p) => p.listing.id === u.id && p.release.version === u.version)) throw new Error(`${u.id} ${u.version} is in plugins/unlisted.toml, and was never out: take it from there, or raise its version`);
  }
  const plugins = structuredClone(old);
  for (const { listing, release } of packed) {
    const { path, ...facts } = release;
    if (gone(listing.id, facts.version)) continue;
    const at = plugins.findIndex((p) => p.id === listing.id);
    const out = at < 0 ? [] : plugins[at].versions;
    const same = out.find((v) => v.version === facts.version);
    if (same) {
      if (same.fingerprint !== facts.fingerprint) notes.push(`${listing.id}: its files changed, but its version is ${facts.version} still, which is out: nothing of it is published. Raise the version in its plugin.toml to publish it.`);
      continue;
    }
    const newer = out.find((v) => compare(v.version, facts.version) > 0);
    if (newer) throw new Error(`${listing.id} ${facts.version} is older than ${newer.version}, which is out`);
    const file = `packages/${listing.id}/${facts.version}-${facts.sha256.slice(0, 16)}.skplugin`;
    const next = { ...listing, versions: [{ ...facts, commit, file }, ...out] };
    if (at < 0) plugins.push(next);
    else plugins[at] = next;
    fresh.push({ id: listing.id, version: facts.version, file, path });
  }
  for (const p of plugins) p.versions = p.versions.filter((v) => !gone(p.id, v.version));
  const left = plugins.filter((p) => p.versions.length).sort((a, b) => (a.id < b.id ? -1 : 1));
  return { plugins: left, fresh, notes };
}

/** What was out and is missing now, though nothing says that it should be. */
export function missing(old, now, unlisted) {
  const out = [];
  for (const p of old) {
    for (const v of p.versions) {
      const is = now.find((x) => x.id === p.id)?.versions.find((x) => x.version === v.version);
      if (is ? !isDeepStrictEqual(is, v) : !unlisted.some((u) => u.id === p.id && u.version === v.version)) out.push(`${p.id} ${v.version}`);
    }
  }
  return out;
}

/** The entries of plugins/advisories.toml, none of the old ones lost. */
export function advise(old, mine) {
  const numbers = mine.map((a) => a.entry);
  const twice = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (twice !== undefined) throw new Error(`plugins/advisories.toml has two entries with the number ${twice}`);
  const lost = old.filter((a) => !numbers.includes(a.entry)).map((a) => a.entry);
  if (lost.length) throw new Error(`plugins/advisories.toml lost ${lost.join(", ")}: an entry is taken back with \`withdrawn = true\`, and stays there`);
  return mine;
}

/** What is out: from each place, null for one that says there is nothing. An error when that isn't
 *  sure. */
export async function published(places, path, first, get = globalThis.fetch) {
  const found = [];
  const why = [];
  for (const place of places) {
    try {
      const r = await get(`${place}/${path}`, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(60_000) });
      if (r.ok) found.push({ place, bytes: Buffer.from(await r.arrayBuffer()) });
      else if (r.status === 404) why.push(`${place}: nothing there`);
      else throw new Error(`answered ${r.status}`);
    } catch (e) {
      // (an outage is not "nothing was ever published")
      if (first) throw new Error(`${place}/${path}: ${e.message}: it isn't sure that nothing is out`);
      why.push(`${place}: ${e.message}`);
    }
  }
  if (first && found.length) throw new Error(`${found[0].place}/${path} is there: this is not the first time`);
  if (!first && !found.length) throw new Error(`${path} is at none of the places (${why.join("; ")}). When nothing was ever published, start the workflow by hand and say so.`);
  return found;
}

async function main() {
  const { values: o } = parseArgs({ options: { cli: { type: "string" }, out: { type: "string" }, commit: { type: "string" }, first: { type: "boolean", default: false }, place: { type: "string", multiple: true }, plugins: { type: "string", default: "plugins" } } });
  if (!o.cli || !o.out || !/^[0-9a-f]{40}$/.test(o.commit ?? "")) throw new Error("usage: node tools/plugins/catalog.mjs --cli <spaceknife-cli> --out <folder> --commit <sha> [--first] [--place <address> …]");
  const places = o.place ?? process.env.PLACES?.split(" ") ?? PLACES;
  const cli = (...args) => JSON.parse(execFileSync(resolve(o.cli), ["plugin", ...args], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] }));
  const work = mkdtempSync(join(tmpdir(), "sk-catalog-"));
  const out = resolve(o.out);
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
  try {
    /** The newest edition, its signature seen to be good by the program itself. */
    const old = async (paper) => {
      let best = null;
      for (const { place, bytes } of await published(places, PAPERS[paper], o.first)) {
        const file = join(work, "old.json");
        writeFileSync(file, bytes);
        const is = cli("paper", paper, file);
        console.log(`${place}/${PAPERS[paper]}: number ${is.serial}, well signed`);
        if (!best || is.serial > best.serial) best = is;
      }
      return best && { serial: best.serial, ...JSON.parse(best.text) };
    };
    const was = { official: await old("official"), advisories: await old("advisories") };

    const unlisted = cli("toml", join(o.plugins, "unlisted.toml")).versions ?? [];
    const folders = readdirSync(o.plugins, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(o.plugins, d.name, "plugin.toml")));
    const packed = folders.map((d) => {
      const to = join(work, d.name);
      mkdirSync(to);
      const made = cli("pack", "--official", "--json", "--out", to, join(o.plugins, d.name));
      if (made.listing.id !== d.name) throw new Error(`plugins/${d.name} says it is ${made.listing.id}`);
      return made;
    });
    const before = was.official?.plugins ?? [];
    const { plugins, fresh, notes } = merge(before, packed, unlisted, o.commit);
    const lost = missing(before, plugins, unlisted);
    if (lost.length) throw new Error(`out before and missing now: ${lost.join(", ")}`);
    const advisories = advise(was.advisories?.advisories ?? [], cli("toml", join(o.plugins, "advisories.toml")).advisories ?? []);

    const generated = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const put = (paper, content) => {
      const file = join(out, "sign", `${paper}.txt`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(content));
      cli("paper", paper, file, "--text"); // a program that reads it takes it, all of it
      console.log(`${paper}: number ${content.serial} is to be signed`);
    };
    mkdirSync(out, { recursive: true });
    let changed = false;
    if (!was.official || !isDeepStrictEqual(before, plugins)) {
      changed = true;
      put("official", { format: 1, serial: (was.official?.serial ?? 0) + 1, generated, plugins });
      for (const f of fresh) {
        mkdirSync(dirname(join(out, f.file)), { recursive: true });
        writeFileSync(join(out, f.file), readFileSync(f.path));
        console.log(`new: ${f.id} ${f.version}`);
      }
    }
    if (!was.advisories || !isDeepStrictEqual(was.advisories.advisories, advisories)) {
      changed = true;
      put("advisories", { serial: (was.advisories?.serial ?? 0) + 1, generated, advisories });
    }
    for (const n of notes) console.log(process.env.GITHUB_ACTIONS ? `::warning::${n}` : n);
    if (!changed) console.log("nothing to publish: no plugin has a new version, and the advisories are as they were");
    writeFileSync(join(out, "notes.txt"), notes.map((n) => `${n}\n`).join(""));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${e.message}` : e.message);
    process.exit(1);
  });
}
