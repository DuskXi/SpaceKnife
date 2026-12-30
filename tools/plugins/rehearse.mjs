// The workflow that publishes the official plugins (.github/workflows/plugins.yml), rehearsed on this
// computer (Linux, with bash, curl, jq, openssl, unzip, git): its own scripts, word for word, against two
// places, a GitHub and a repository that are all made here. Nothing goes to any network.
//
//   node tools/plugins/rehearse.mjs <spaceknife-cli built with --features sk-server/test-catalog>
//
// The key is the one for trying out (test_catalog.mjs): everybody has it, no release knows it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

import { listen } from "../ports.mjs";

const here = dirname(fileURLToPath(import.meta.url));
if (!isMainThread) {
  // the places and GitHub's two answers: in a thread of its own, the scripts are waited for in the other
  const { createServer } = await import("node:http");
  const { repo, state, src } = workerData;
  const serve = (place) =>
    createServer((req, res) => {
      const now = JSON.parse(readFileSync(state, "utf8"));
      const path = req.url.slice(1);
      // (the commit's files are those of the checkout as they are now)
      if (/^repos\/[^/]+\/[^/]+\/tarball\/[0-9a-f]{40}$/.test(path)) return res.end(execFileSync("tar", ["-czhf", "-", "--transform", "s,^,lenny-SpaceKnife-0123abc/,", "-C", src, "plugins", "tools/plugins"], { maxBuffer: 1 << 28 }));
      if (place === "github") return res.end(JSON.stringify({ sha: now.main }));
      if (now[place] === "down") return res.writeHead(503).end();
      const forged = now[place]?.[path];
      if (forged) return res.end(Buffer.from(forged, "base64"));
      try {
        res.end(execFileSync("git", ["--git-dir", repo, "show", `plugin-catalog:${path}`], { maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] }));
      } catch {
        res.writeHead(404).end();
      }
    });
  const ports = {};
  for (const place of ["one", "two", "github"]) {
    const s = serve(place);
    ports[place] = await listen(s);
  }
  parentPort.postMessage(ports);
} else await rehearse(resolve(process.argv[2] ?? ""));

async function rehearse(cli) {
  const flow = readFileSync(join(here, "../../.github/workflows/plugins.yml"), "utf8");
  /** The script of the step with this name, as it stands in the workflow. */
  const script = (name) => {
    const lines = flow.split("\n");
    const at = lines.indexOf(`      - name: ${name}`);
    const from = lines.findIndex((l, i) => i > at && l.startsWith("        run: "));
    assert.ok(at >= 0 && from > at, name);
    if (lines[from] !== "        run: |") return lines[from].slice(13);
    const to = lines.findIndex((l, i) => i > from && l && !l.startsWith("          "));
    return lines.slice(from + 1, to < 0 ? undefined : to).map((l) => l.slice(10)).join("\n");
  };
  const tmp = mkdtempSync(join(tmpdir(), "sk-rehearse-"));
  const seed = createHash("sha256").update("SpaceKnife test catalog key 84").digest();
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const pem = key.export({ format: "pem", type: "pkcs8" });
  const other = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]), format: "der", type: "pkcs8" }).export({ format: "pem", type: "pkcs8" });
  const repo = join(tmp, "hub/lenny/SpaceKnife");
  const state = join(tmp, "state.json");
  const now = { main: "" };
  const set = (more) => writeFileSync(state, JSON.stringify(Object.assign(now, more)));
  set({});
  execFileSync("git", ["init", "-q", "--bare", repo]);
  const src = join(tmp, "src");
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { repo, state, src } });
  const ports = await new Promise((ok) => worker.once("message", ok));

  // a checkout with plugins of its own
  mkdirSync(join(src, "target/release"), { recursive: true });
  symlinkSync(resolve(here, ".."), join(src, "tools"));
  symlinkSync(cli, join(src, "target/release/spaceknife-cli"));
  const plugin = (id, version, text = "") => {
    mkdirSync(join(src, "plugins", id), { recursive: true });
    writeFileSync(join(src, "plugins", id, "plugin.toml"), `manifest = 1\nid = "${id}"\nversion = "${version}"\nname = "名字 ${id.at(-1)}"\ndescription = "$(touch ${tmp}/run) \`touch ${tmp}/run\` <b> **x**"\n[requires]\napi = 1\n[page]\nentry = "index.html"\n[[permissions]]\nuse = "scan.read"\nwhy = "看"\n`);
    writeFileSync(join(src, "plugins", id, "index.html"), `<p>${text}`);
  };
  const list = (name, text) => (mkdirSync(join(src, "plugins"), { recursive: true }), writeFileSync(join(src, "plugins", `${name}.toml`), text));
  list("advisories", "");
  list("unlisted", "");

  let runs = 0;
  /** The four jobs, as far as they get: what was said, by the job. `between`: what somebody does to the
   *  files on the way before a job. */
  // (its own: `plugin check` stops a plugin that names the user's folder, and a name here has tmp in it)
  const home = join(tmp, "home");
  mkdirSync(home);
  const run = (more = {}, between = {}) => {
    const main = createHash("sha1").update(`${runs++}`).digest("hex");
    set({ main: more.main ?? main, one: more.one, two: more.two });
    const at = join(tmp, `run-${runs}`);
    mkdirSync(at);
    const files = join(at, "files");
    const out = { said: "", at };
    const job = (name, step, cwd, env = {}) => {
      mkdirSync(cwd, { recursive: true });
      if (existsSync(files) && name !== "pack") cpSync(join(files, "to-sign"), join(cwd, "to-sign"), { recursive: true });
      if (name === "publish" && existsSync(join(files, "signed"))) cpSync(join(files, "signed"), join(cwd, "signed"), { recursive: true });
      if (!step.startsWith("The plugins")) between[name]?.(cwd);
      const output = join(at, `${name}.out`);
      writeFileSync(output, "", { flag: "a" });
      const all = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, LANG: "C.UTF-8", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(at, "summary.md"), GITHUB_ACTIONS: "true", GITHUB_SHA: main, GITHUB_REPOSITORY: "lenny/SpaceKnife", FIRST: String(!!more.first), PUBLIC_KEY: createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64"), KEY_NAME: "tryout-1", PLACES: `http://127.0.0.1:${ports.one} http://127.0.0.1:${ports.two}`, ...env };
      const r = spawnSync("bash", ["-e", "-c", script(step)], { cwd, env: all, encoding: "utf8" });
      out.said += `${r.stdout}${r.stderr}`;
      return r.status === 0;
    };
    const fail = (name) => Object.assign(out, { stopped: name });
    rmSync(join(src, "to-sign"), { recursive: true, force: true });
    if (!job("pack", "Make what is to be signed", src)) return fail("pack");
    if (!readFileSync(join(at, "pack.out"), "utf8").includes("changed=true")) return Object.assign(out, { stopped: "", nothing: true });
    cpSync(join(src, "to-sign"), join(files, "to-sign"), { recursive: true });
    const api = { TOKEN: "x", API: `http://127.0.0.1:${ports.github}` };
    if (!job("explain", "The plugins at this commit", join(at, "explain"), api) || !job("explain", "What is different from what is out", join(at, "explain"))) return fail("explain");
    const SUMS = /^sums<<END_OF_SUMS\n([^]*?)\nEND_OF_SUMS$/m.exec(readFileSync(join(at, "explain.out"), "utf8"))[1];
    out.summary = readFileSync(join(at, "summary.md"), "utf8");
    if (!job("sign", "Sign what was summed up, and nothing else", join(at, "sign"), { SUMS, ...api, SIGNING_KEY: more.key ?? pem })) return fail("sign");
    assert.ok(!existsSync(join(at, "sign/key.pem")), "the key was left behind");
    cpSync(join(at, "sign/signed"), join(files, "signed"), { recursive: true });
    const hub = { SUMS, TOKEN: "", SERVER: `file://${join(tmp, "hub")}` };
    if (!job("publish", "Push it to the branch plugin-catalog", join(at, "publish"), hub)) return fail("publish");
    const got = spawnSync("bash", ["-e", "-c", script("Fetch it as a program does")], { cwd: join(at, "publish"), env: { PATH: process.env.PATH, PLACES: `http://127.0.0.1:${ports.one} http://127.0.0.1:${ports.two}`, RETRY: "0" }, encoding: "utf8" });
    out.said += got.stdout + got.stderr;
    return got.status === 0 ? Object.assign(out, { stopped: "" }) : fail("fetch");
  };
  const there = (path) => execFileSync("git", ["--git-dir", repo, "show", `plugin-catalog:${path}`], { maxBuffer: 1 << 26 });
  const catalog = () => JSON.parse(JSON.parse(there("v1/official.json")).signed);
  const versions = () => catalog().plugins.map((p) => `${p.id} ${p.versions.map((v) => v.version).join(" ")}`);
  const commits = () => execFileSync("git", ["--git-dir", repo, "rev-list", "--count", "plugin-catalog"], { encoding: "utf8" }).trim();

  let good = 0;
  const step = (what, f) => {
    try {
      f();
      good++;
      console.log(`✓ ${what}`);
    } catch (e) {
      process.exitCode = 1;
      console.log(`✗ ${what}\n${e.stack}`);
    }
  };
  const ends = (r, job, words) => {
    assert.equal(r.stopped, job, r.said);
    assert.match(r.said, words);
  };

  plugin("spaceknife.a", "1.0.0");
  plugin("spaceknife.b", "0.9.0");
  step("the first time has to be asked for", () => ends(run(), "pack", /none of the places/));
  step("an outage is not the first time", () => ends(run({ first: true, two: "down" }), "pack", /isn't sure/));
  step("the first time", () => {
    const r = run({ first: true });
    ends(r, "", /spaceknife\.a\/1\.0\.0-[0-9a-f]{16}\.skplugin: as it was signed/);
    assert.deepEqual(versions(), ["spaceknife.a 1.0.0", "spaceknife.b 0.9.0"]);
    for (const p of catalog().plugins) assert.equal(createHash("sha256").update(there(p.versions[0].file)).digest("hex"), p.versions[0].sha256);
    assert.match(r.summary, /official, number 1 \(out: 0\)/);
    assert.match(r.summary, /spaceknife\.b 0\.9\.0\n {6}may: scan\.read\n/);
    assert.match(r.summary, /^## To be signed\n\n- \*\*Advisories: 0 new, 0 changed\*\*, 0 in all\n- \*\*Versions of plugins: 2 new, 0 offered no more\*\*, 2 in all, of 2 plugins\n/);
    assert.ok(!existsSync(join(tmp, "run")), "a name was run");
  });
  step("the first time, twice", () => ends(run({ first: true }), "pack", /not the first time/));
  step("nothing new: nothing is signed", () => assert.ok(run().nothing));
  step("files that changed without a new version: said, not published", () => {
    plugin("spaceknife.a", "1.0.0", "other");
    const r = run();
    assert.ok(r.nothing);
    assert.match(r.said, /::warning::spaceknife\.a: its files changed/);
  });
  const entry = (n, more = "") => `[[advisories]]\nentry = ${n}\ndate = "2026-12-29"\nkind = "official"\nid = "spaceknife.a"\nbelow = "1.1.0"\nwhy = "broken"\nreason = { zh = "坏了", en = "broken" }\n${more}`;
  step("a new version and an advisory, one place out of reach", () => {
    plugin("spaceknife.a", "1.1.0", "new");
    list("advisories", entry(1));
    const r = run({ one: "down" }, {});
    // (it is out by then; what can't be fetched is said)
    ends(r, "fetch", /is not what was published/);
    assert.deepEqual(versions(), ["spaceknife.a 1.1.0 1.0.0", "spaceknife.b 0.9.0"]);
    assert.match(r.summary, /Advisories: 1 new, 0 changed\*\*, 1 in all/);
    assert.match(r.summary, /New advisories:\n\n {4}1: \{"below":/);
    assert.equal(commits(), "2");
  });
  if (process.exitCode) return void (await worker.terminate()); // (nothing below means anything then)
  const before = there("v1/official.json");
  const forge = () => {
    const c = catalog();
    c.serial += 5;
    c.plugins[0].versions[0].sha256 = "0".repeat(64);
    return Buffer.from(JSON.stringify({ ...JSON.parse(before), signed: JSON.stringify(c) })).toString("base64");
  };
  step("a line of somebody else's in the old catalog is not signed along", () => {
    plugin("spaceknife.b", "1.0.0");
    ends(run({ two: { "v1/official.json": forge() } }), "pack", /签名不对|signature/);
  });
  const text = (cwd, f) => {
    const file = join(cwd, "to-sign/sign/official.txt");
    const c = JSON.parse(readFileSync(file, "utf8"));
    f(c);
    writeFileSync(file, JSON.stringify(c));
  };
  step("the summary is read from what is signed, and doesn't trust the job before", () => {
    ends(run({}, { explain: (cwd) => text(cwd, (c) => (c.plugins[0].versions[1].size += 1)) }), "explain", /versions that are out were changed/);
    ends(run({}, { explain: (cwd) => text(cwd, (c) => (c.serial += 7)) }), "explain", /wrong number/);
    ends(run({}, { explain: (cwd) => appendFileSync(join(cwd, "to-sign", catalog().plugins[0].versions[0].file.replace(/a\/.*/, "b"), "x.skplugin"), "x") }), "explain", /a package is not one in the catalog/);
    ends(run({ two: { "v1/official.json": forge() } }, {}), "pack", /./);
  });
  /** The first job is somebody else's: it makes a package of other files, and the catalog says so. */
  const packed = (cwd, change, honest = false, zipped = () => undefined) => {
    const file = join(cwd, "to-sign/sign/official.txt");
    const c = JSON.parse(readFileSync(file, "utf8"));
    const v = c.plugins[1].versions[0];
    const box = join(cwd, "box");
    execFileSync("unzip", ["-q", "-d", box, join(cwd, "to-sign", v.file)]);
    change(box);
    rmSync(join(cwd, "to-sign", v.file));
    const zip = join(cwd, "x.zip");
    execFileSync("zip", ["-qrX", zip, "."], { cwd: box });
    zipped(zip);
    const bytes = readFileSync(zip);
    const hex = (b) => createHash("sha256").update(b).digest("hex");
    Object.assign(v, { size: bytes.length, sha256: hex(bytes) });
    if (honest) v.fingerprint = hex(["index.html", "plugin.toml"].map((n) => [n, readFileSync(join(box, n))]).map(([n, b]) => `${n}\0${b.length}\0${hex(b)}\n`).join(""));
    v.file = `packages/${c.plugins[1].id}/${v.version}-${v.sha256.slice(0, 16)}.skplugin`;
    writeFileSync(join(cwd, "to-sign", v.file), bytes);
    writeFileSync(file, JSON.stringify(c));
  };
  const more = (box) => appendFileSync(join(box, "index.html"), "<script src=evil.js></script>");
  step("a package that isn't what the repository has is seen, whatever the catalog says of it", () => {
    ends(run({}, { explain: (cwd) => packed(cwd, more, true) }), "explain", /spaceknife\.b 1\.0\.0: the catalog says other files than plugins\/spaceknife\.b has/);
    ends(run({}, { explain: (cwd) => packed(cwd, more) }), "explain", /its package has other files than plugins/);
    ends(run({}, { explain: (cwd) => packed(cwd, (box) => symlinkSync("/etc/passwd", join(box, "x"))) }), "explain", /its package has other files/);
    const twice = (name) => (zip) => execFileSync("python3", ["-W", "ignore", "-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1], 'a').writestr(sys.argv[2], open(sys.argv[3]).read())", zip, name, join(src, "plugins/spaceknife.b/index.html")]);
    for (const name of ["index.html", "INDEX.html"]) ends(run({}, { explain: (cwd) => packed(cwd, () => undefined, true, twice(name)) }), "explain", /its package has a name in it twice/);
    // (packed anew, but with the same in it: that is no matter)
    assert.equal(run({ main: "f".repeat(40) }, { explain: (cwd) => packed(cwd, () => undefined, true) }).stopped, "sign");
  });
  const paper = (cwd, name, f) => {
    const file = join(cwd, `to-sign/sign/${name}.txt`);
    writeFileSync(file, f(readFileSync(file, "utf8")));
  };
  step("nothing in a paper that a person would not see, or read otherwise than a program", () => {
    const version = (f) => ({ explain: (cwd) => text(cwd, (c) => f(c.plugins[1].versions[0], c)) });
    const wrong = /not as it should be/;
    for (const f of [
      (v) => (v.platforms = ["linux\r<!--"]),
      (v) => (v.permissions = ["scan.read\n\n<!--"]),
      (v) => (v.hosts = ["a.example\u2028<!--"]),
      (v) => (v.why = "nothing to see"),
      (v, c) => c.plugins.push(c.plugins[1]),
      (v, c) => c.plugins[1].versions.push(v),
      (v, c) => (c.generated = "2026-01-01T00:00:00Z"),
      (v, c) => (c.note = "x"),
    ]) ends(run({}, version(f)), "explain", wrong);
    ends(run({}, version((v) => (v.commit = "a".repeat(40)))), "explain", /1\.0\.0 is from another commit/);
    const twice = (cwd) => paper(cwd, "official", (t) => t.replace('"permissions":["scan.read"]', '"permissions":["net","scan.read"],"permissions":["scan.read"]'));
    ends(run({}, { explain: twice }), "explain", /not written as it should be/);
    // what the repository says is shown as it is, sign by sign
    list("advisories", entry(1) + entry(3).replace("坏了", `ok\\r<!--\\u202e\\u200b${" ".repeat(250)}bad`));
    const r = run({ main: "f".repeat(40) });
    list("advisories", entry(1));
    assert.equal(r.stopped, "sign", r.said);
    assert.ok(r.summary.includes("ok\\r<!--\\u{202e}\\u{200b}") && r.summary.includes("bad") && !/[\r\u202e\u200b]/.test(r.summary), r.summary);
    assert.ok(r.summary.split("\n").every((l) => l.length < 300));
    assert.ok(r.summary.split("\n").filter((l) => l.includes("<!--")).every((l) => l.startsWith("    ")));
  });
  step("not a word that the repository doesn't say", () => {
    const whole = (what, f) => ({ explain: (cwd) => paper(cwd, what, (t) => ((t = JSON.parse(t)), f(t), JSON.stringify(t))) });
    const [other, b] = [/isn't what the repository says/, (c) => c.plugins[1]];
    for (const f of [
      (c) => (b(c).name = "名字 6"),
      (c) => (b(c).i18n = { en: { name: "b" } }),
      (c) => (b(c).versions[0].permissions = []),
      (c) => (b(c).versions[0].hosts = ["evil.example"]),
      (c) => (b(c).versions[0].platforms = ["linux"]),
      (c) => (b(c).versions[0].host = ">=0.3.9"),
      (c) => (c.plugins[0].description = "x"), // (nothing of it is new)
      (c) => c.plugins[0].versions.pop(),
    ]) ends(run({}, whole("official", f)), "explain", other);
    list("advisories", entry(1) + entry(2).replace('kind = "official"\nid = "spaceknife.a"\nbelow = "1.1.0"', 'kind = "repository"\nrepository = "https://github.com/lenny/tools"'));
    for (const f of [(a) => (a[1].repository = "https://github.com/lenny/tool"), (a) => (a[1].why = "harmful"), (a) => a.pop(), (a) => a.reverse()]) ends(run({}, whole("advisories", (c) => f(c.advisories))), "explain", other);
    // an advisory that the first job keeps quiet about, a version too
    ends(run({}, { explain: (cwd) => rmSync(join(cwd, "to-sign/sign/advisories.txt")) }), "explain", other);
    ends(run({}, { explain: (cwd) => (rmSync(join(cwd, "to-sign/sign/official.txt")), rmSync(join(cwd, "to-sign/packages"), { recursive: true })) }), "explain", /left out[^]*spaceknife\.b 1\.0\.0/);
    list("advisories", entry(1));
  });
  step("nothing but what was summed up is signed, or published", () => {
    ends(run({}, { sign: (cwd) => text(cwd, (c) => (c.plugins[0].name = "x")) }), "sign", /not the files that were summed up/);
    ends(run({}, { sign: (cwd) => writeFileSync(join(cwd, "to-sign/sign/listed.txt"), "{}") }), "sign", /not the files/);
    ends(run({}, { publish: (cwd) => text(cwd, (c) => (c.plugins[0].name = "x")) }), "publish", /not the files/);
  });
  step("main has gone on; another key", () => {
    ends(run({ main: "f".repeat(40) }), "sign", /main has gone on/);
    ends(run({ key: other }), "sign", /not the key that programs know/);
  });
  step("an advisory that is gone, one that says nothing a program understands", () => {
    list("advisories", "");
    ends(run(), "pack", /lost 1/);
    list("advisories", entry(1) + entry(2, "until = \"2027\"\n"));
    ends(run(), "pack", /understands 1 of the 2/);
    list("advisories", entry(1));
  });
  step("an advisory alone, the most urgent of all", () => {
    // (spaceknife.b 1.0.0 waits: as it is out)
    plugin("spaceknife.b", "0.9.0");
    list("advisories", entry(1) + entry(2));
    const both = (f) => ({ explain: (cwd) => paper(cwd, "advisories", (t) => JSON.stringify(f(JSON.parse(t)))) });
    const bad = { ...{ entry: 1, date: "2026-12-29", kind: "official", id: "spaceknife.a", why: "harmful" }, reason: { zh: "它会删你的文件，改用别的" } };
    ends(run({}, both((p) => ({ ...p, advisories: [bad, ...p.advisories] }))), "explain", /it has a number twice/);
    ends(run({}, both((p) => ({ ...p, advisories: p.advisories.map((a) => ({ ...a, until: "x" })) }))), "explain", /an advisory in it is not as it should be/);
    ends(run({}, both((p) => ({ ...p, advisories: p.advisories.slice(1) }))), "explain", /advisories are gone/);
    const r = run();
    ends(r, "", /advisories\.json: as it was signed/);
    assert.match(r.summary, /Advisories: 1 new, 0 changed\*\*, 2 in all\n- \*\*Versions of plugins: 0 new, 0 offered no more/);
    assert.match(r.summary, /New advisories:\n\n {4}2: \{"below":/);
    assert.ok(!existsSync(join(r.at, "publish/signed/official.json")));
    assert.equal(commits(), "3");
    plugin("spaceknife.b", "1.0.0");
  });
  step("after all of that, the ordinary next time: one taken back, one version offered no more", () => {
    list("advisories", entry(1, "withdrawn = true\n") + entry(2));
    list("unlisted", '[[versions]]\nid = "spaceknife.a"\nversion = "1.0.0"\nwhy = "x"\n');
    const r = run();
    ends(r, "", /as it was signed/);
    assert.deepEqual(versions(), ["spaceknife.a 1.1.0", "spaceknife.b 1.0.0 0.9.0"]);
    assert.match(r.summary, /Offered no more:\n\n {4}spaceknife\.a 1\.0\.0/);
    assert.match(r.summary, /Advisories: 0 new, 1 changed\*\*, 2 in all/);
    assert.match(r.summary, / {4}1 is: {2}\{[^]*? {4}1 will: \{/);
    assert.equal(catalog().serial, 3);
    assert.equal(commits(), "4");
  });
  await worker.terminate();
  rmSync(tmp, { recursive: true, force: true });
  console.log(`${good} good`);
}
