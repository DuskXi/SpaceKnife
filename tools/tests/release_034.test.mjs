// packaging/release-034.mjs: the files the update tests start from, without counting as downloads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { NOT_COUNTED, take } from "../../packaging/release-034.mjs";
import { started } from "../../workers/download/counts.js";

const dir = mkdtempSync(join(tmpdir(), "sk-034-"));
const asked = [];
let answers = (res) => res.end("the file");
const server = createServer((req, res) => {
  asked.push(req);
  answers(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const sha = createHash("sha256").update("the file").digest("hex");
const want = new Map([["a.zip", sha], ["none.zip", undefined]]);
const run = async (more = {}) => {
  const [said, released] = [[], []];
  const fromRelease = more.fromRelease ?? ((name) => writeFileSync(join(dir, name), "the file"));
  await take(dir, ["a.zip"], want, (name) => (released.push(name), fromRelease(name)), { base, say: (s) => said.push(s) });
  return { said: said.join("\n"), released };
};
const clean = () => rmSync(join(dir, "a.zip"), { force: true });

test("through the download address, under the name that isn't counted", async () => {
  const { said, released } = await run();
  assert.deepEqual(released, []);
  assert.match(said, /through the download address/);
  assert.equal(readFileSync(join(dir, "a.zip"), "utf8"), "the file");
  const { url, headers } = asked.at(-1);
  assert.equal(url, `/v0.3.4/a.zip?v=${sha.slice(0, 16)}`);
  assert.ok(headers["user-agent"].startsWith(NOT_COUNTED));
  // the Worker's own rule, on a real name: this one isn't a download, a browser's is
  const file = "https://dl.spaceknife.kaltsit.dev/v0.3.4/SpaceKnife-0.3.4-Setup-x64.exe";
  assert.equal(started(new Request(file, { headers: { "User-Agent": NOT_COUNTED } })), null);
  assert.ok(started(new Request(file, { headers: { "User-Agent": "Mozilla/5.0" } })));
});

test("what is there already isn't fetched again", async () => {
  const before = asked.length;
  assert.match((await run()).said, /there already/);
  assert.equal(asked.length, before);
});

for (const [what, answer] of [
  ["it has another file", (res) => res.end("another file")],
  ["it doesn't have it", (res) => res.writeHead(404).end()],
  ["the connection breaks", (res) => (res.writeHead(200, { "Content-Length": "100" }), res.write("the"), setTimeout(() => res.destroy(), 20))],
])
  test(`from the release when ${what}`, async () => {
    clean();
    answers = answer;
    const { said, released } = await run();
    assert.deepEqual(released, ["a.zip"]);
    assert.match(said, /from the release/);
    assert.equal(readFileSync(join(dir, "a.zip"), "utf8"), "the file");
  });

test("nothing but the file GitHub states passes", async () => {
  clean();
  await assert.rejects(run({ fromRelease: (name) => writeFileSync(join(dir, name), "something else") }), /isn't the file/);
  await assert.rejects(take(dir, ["none.zip"], want, () => {}, { base, say() {} }), /no SHA-256/);
});
