// The Worker behind the download links (workers/download): what it fetches, and what it never does.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import worker, { target } from "../../workers/download/worker.js";

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const FILE = "https://github.com/DuskXi/SpaceKnife/releases/download/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe";
const STORED = "https://release-assets.githubusercontent.com/x?sig=1";

/** GitHub as the test wants it: URL → answer; the URLs asked for are returned. */
function github(answers) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push(String(url));
    assert.equal(init.redirect, "manual");
    const a = answers[String(url)];
    if (!a) throw new Error(`asked for ${url}`);
    return a();
  };
  return asked;
}
const moved = (to) => () => new Response(null, { status: 302, headers: { Location: to } });
const ask = (path, init) => worker.fetch(new Request(`https://dl.example.test${path}`, init));

test("a release's file comes from GitHub and may be kept for good", async () => {
  const asked = github({
    [FILE]: moved(STORED),
    [STORED]: () =>
      new Response("setup", {
        headers: { "Content-Type": "application/octet-stream", "Content-Length": "5", ETag: '"a"', "x-ms-request-id": "z", "Set-Cookie": "a=b" },
      }),
  });
  const res = await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe?v=0123456789abcdef");
  assert.deepEqual(asked, [FILE, STORED]);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "setup");
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(res.headers.get("ETag"), '"a"');
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(res.headers.get("x-ms-request-id"), null);
  assert.equal(res.headers.get("Set-Cookie"), null);
});

test("a range the cache leaves to the Worker is answered as one", async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(init.headers.Range);
    if (String(url) === FILE) return moved(STORED)();
    return new Response("et", { status: 206, headers: { "Content-Range": "bytes 1-2/5", "Content-Length": "2" } });
  };
  const res = await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe", { headers: { Range: "bytes=1-2" } });
  assert.deepEqual(seen, ["bytes=1-2", "bytes=1-2"]);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("Content-Range"), "bytes 1-2/5");
  assert.equal(await res.text(), "et");
});

test("the plugin catalog is kept for minutes, a plugin's package for good", () => {
  const branch = "https://raw.githubusercontent.com/DuskXi/SpaceKnife/plugin-catalog/";
  assert.deepEqual(target("/plugins/index.json"), { url: `${branch}index.json`, keep: "public, max-age=300" });
  const pack = target("/plugins/spaceknife.ai-chat/1.0.0.skplugin");
  assert.equal(pack.url, `${branch}spaceknife.ai-chat/1.0.0.skplugin`);
  assert.match(pack.keep, /immutable/);
});

test("nothing but this repository's files is fetched", async () => {
  const asked = github({});
  for (const path of [
    "/https://example.com/x", "//example.com/x", "/v0.3.8/", "/v0.3.8/a/b", "/v0.3.8/..%2f..%2fx", "/v0.3.8/%2e%2e/x", "/v0.3.8/.hidden",
    "/latest/x.exe", "/v1/x", "/v0.3.8/a%0d%0ab", "/v0.3.8/a@b", "/plugins/", "/plugins/../x", "/plugins/a%2f%2e%2e%2fx", "/plugins/.git/config",
    "/plugins/a/b/c/d/e", `/v0.3.8/${"a".repeat(201)}`, "/DuskXi/SpaceKnife", "/robots.txt",
  ]) {
    const res = await ask(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get("Cache-Control"), "no-store", path);
  }
  assert.equal((await ask("/v0.3.8/x", { method: "POST", body: "x" })).status, 405);
  assert.deepEqual(asked, []);
});

test("a redirect to anywhere but GitHub's file host is not followed", async () => {
  for (const to of ["https://example.com/x", "http://release-assets.githubusercontent.com/x", "https://githubusercontent.com.example.com/x", "", "::"]) {
    const asked = github({ [FILE]: moved(to) });
    const res = await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe");
    assert.equal(res.status, 302, to);
    assert.equal(res.headers.get("Location"), FILE);
    assert.deepEqual(asked, [FILE]);
  }
});

test("a file that isn't there yet is asked for again next time; any other trouble leads to GitHub", async () => {
  github({ [FILE]: () => new Response("Not Found", { status: 404 }) });
  let res = await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe");
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const broken = () => {
    throw new TypeError("network");
  };
  for (const second of [() => new Response("", { status: 503 }), () => new Response("", { status: 429 }), moved(STORED), broken]) {
    github({ [FILE]: moved(STORED), [STORED]: second });
    res = await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe");
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), FILE);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  }
});
