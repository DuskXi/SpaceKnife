// The Worker behind the download links (workers/download): what it fetches, what it never does, and
// what it counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { runInNewContext } from "node:vm";

import { cameFrom, Counts, source, started } from "../../workers/download/counts.js";
import { serve, target } from "../../workers/download/files.js";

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
const request = (path, init) => new Request(`https://dl.example.test${path}`, init);
const ask = (path, init, fetched) => serve(request(path, init), fetched);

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

test("GitHub's part of the count: a whole file it handed out, nothing else", async () => {
  const seen = [];
  const note = (tag, file) => seen.push(`${tag} ${file}`);
  const good = { [FILE]: moved(STORED), [STORED]: () => new Response("setup") };
  github(good);
  await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe", {}, note);
  assert.deepEqual(seen, ["v0.3.8 SpaceKnife-0.3.8-Setup-x64.exe"]);
  github(good);
  await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe", { method: "HEAD" }, note);
  github({ [FILE]: () => new Response("", { status: 404 }) });
  await ask("/v0.3.8/SpaceKnife-0.3.8-Setup-x64.exe", {}, note);
  assert.equal(seen.length, 1);
});

test("what counts as a download", () => {
  const file = { tag: "v0.3.8", file: "a.exe" };
  const is = (path, headers = {}, method = "GET") => started(request(path, { method, headers }));
  assert.deepEqual(is("/v0.3.8/a.exe?v=1&from=github.com"), file);
  assert.deepEqual(is("/v0.3.8/a.exe", { Range: "bytes=0-" }), file);
  assert.deepEqual(is("/v0.3.8/a.exe", { Range: "bytes=0-1048575" }), file);
  assert.equal(is("/v0.3.8/a.exe", { Range: "bytes=1048576-2097151" }), null); // its other pieces
  assert.equal(is("/v0.3.8/a.exe", {}, "HEAD"), null);
  assert.equal(is("/v0.3.8/a.exe", { "User-Agent": "SpaceKnife-check" }), null);
  assert.equal(is("/plugins/index.json"), null);
  assert.equal(is("/"), null);
});

test("a source is a host name or a word, and nothing else", () => {
  for (const [given, kept] of [
    ["github.com", "github.com"], ["www.Reddit.com", "reddit.com"], ["xhs", "xhs"], ["a", "a"], ["xn--fiqs8s.example", "xn--fiqs8s.example"],
    [null, ""], ["", ""], ["小红书", ""], ["a b", ""], ["<script>", ""], ["https://x.example/a?b=c", ""], ["me@example.com", ""], [".a", ""], ["a".repeat(61), ""],
  ])
    assert.equal(source(given), kept, given);
});

test("the page's word comes first, then the browser's Referer", () => {
  const from = (query, referer) => cameFrom(request(`/v0.3.8/a.exe${query}`, { headers: referer ? { Referer: referer } : {} }));
  assert.equal(from("?from=xhs", "https://spaceknife.kaltsit.dev/"), "xhs");
  assert.equal(from("", "https://www.v2ex.com/t/1234#r5"), "v2ex.com"); // a link straight to the file
  assert.equal(from("?from=%3Cb%3E", "https://old.reddit.com/"), "old.reddit.com");
  assert.equal(from("", "android-app://com.reddit.frontpage/"), "com.reddit.frontpage");
  assert.equal(from("", "https://spaceknife.kaltsit.dev/"), "spaceknife.kaltsit.dev");
  assert.equal(from("", "not an address"), "");
  assert.equal(from(""), "");
});

const HERE = "https://spaceknife.kaltsit.dev";

/** A page with public/from.js: the source it knows, its address afterwards, and where a link goes. */
function visit(address, { referrer = "", agent = "Mozilla/5.0 Chrome/150" } = {}) {
  const at = new URL(address, HERE);
  class Element {
    constructor(href) {
      Object.assign(this, { href });
    }
    get origin() {
      return new URL(this.href).origin;
    }
    get pathname() {
      return new URL(this.href).pathname;
    }
    closest() {
      return this;
    }
  }
  const on = {};
  const document = { referrer, documentElement: { dataset: {} }, addEventListener: (type, f) => (on[type] = f) };
  const later = [];
  const page = {
    document, Element, URL, URLSearchParams,
    location: { search: at.search, hash: at.hash, hostname: at.hostname, origin: at.origin, pathname: at.pathname },
    navigator: { userAgent: agent },
    history: { state: null, replaceState: (_s, _t, to) => (page.address = to) },
    setTimeout: (f) => later.push(f),
    address: at.pathname + at.search + at.hash,
  };
  runInNewContext(readFileSync(new URL("../../site/public/from.js", import.meta.url), "utf8"), page);
  return {
    from: document.documentElement.dataset.from ?? "",
    address: page.address,
    follow(href, type = "click") {
      const a = new Element(new URL(href, HERE + page.address).href);
      on[type]?.({ target: a });
      const went = a.href;
      later.splice(0).forEach((f) => f());
      return { went, left: a.href };
    },
  };
}
const landing = ({ search = "", ...rest }) => visit(`/zh/${search}`, rest).from;

test("the source goes along from page to page, and never stays in the address", () => {
  // into the guide from a search engine, through two of its pages, to the downloads
  let page = visit("/zh/docs/filtering/", { referrer: "https://www.google.com/" });
  for (const next of ["/zh/docs/monitoring/#更新", "/zh/docs/", "/zh/"]) {
    const { went, left } = page.follow(next);
    assert.equal(new URL(went).searchParams.get("from"), "google.com", next);
    assert.equal(left, new URL(next, HERE).href); // the link itself stays as it was
    page = visit(went, { referrer: `${HERE}/zh/docs/x/` });
    assert.equal(page.from, "google.com");
    assert.ok(!page.address.includes("from="), page.address);
  }
  assert.match(visit("/zh/?from=xhs&utm_medium=a#download").address, /^\/zh\/\?utm_medium=a#download$/);
  assert.match(page.follow("/docs/", "auxclick").went, /from=google\.com/); // a new tab
  assert.equal(page.follow("https://github.com/DuskXi/SpaceKnife").went, "https://github.com/DuskXi/SpaceKnife");
  assert.equal(page.follow("#download").went, `${HERE}/zh/#download`);
  assert.equal(visit("/zh/docs/").follow("/zh/").went, `${HERE}/zh/`); // nothing known, nothing added
});

test("the website's page finds out where a visitor came from", () => {
  const wechat = "Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36 MicroMessenger/8.0.60";
  assert.equal(landing({ search: "?from=xhs", referrer: "https://www.google.com/" }), "xhs");
  assert.equal(landing({ search: "?utm_source=chatgpt.com" }), "chatgpt.com");
  assert.equal(landing({ search: "?ref=producthunt" }), "producthunt");
  assert.equal(landing({ search: "?from=xhs&from=timeline", agent: wechat }), "xhs"); // passed on in WeChat
  assert.equal(landing({ referrer: "https://www.zhihu.com/" }), "zhihu.com");
  assert.equal(landing({ referrer: "android-app://com.reddit.frontpage/" }), "com.reddit.frontpage");
  assert.equal(landing({ agent: wechat }), "weixin.qq.com");
  assert.equal(landing({ referrer: "https://mp.weixin.qq.com/", agent: wechat }), "mp.weixin.qq.com");
  assert.equal(landing({ referrer: "https://spaceknife.kaltsit.dev/zh/docs/" }), "");
  assert.equal(landing({ search: "?from=%E5%B0%8F%E7%BA%A2%E4%B9%A6" }), "");
  assert.equal(landing({}), "");
});

/** `ctx.storage.sql` of a Durable Object, over Node's SQLite. */
function database() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...args) {
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows.map((r) => ({ ...r })) };
    },
  };
}

test("downloads are counted by day, file and source, and GitHub's part apart", () => {
  let day = "2026-12-28";
  const c = new Counts(database(), () => day);
  c.serve("v0.3.8", "a.exe", "github.com");
  c.serve("v0.3.8", "a.exe", "github.com");
  c.serve("v0.3.8", "a.exe", "");
  c.fetch("v0.3.8", "a.exe");
  day = "2026-12-29";
  c.serve("v0.3.8", "a.exe", "xhs");
  c.fetch("v0.3.8", "b.dmg");
  assert.deepEqual(c.report(), {
    files: [
      { tag: "v0.3.8", file: "a.exe", served: 4, fetched: 1 },
      { tag: "v0.3.8", file: "b.dmg", served: 0, fetched: 1 },
    ],
    days: [
      { day: "2026-12-28", source: "", served: 1 },
      { day: "2026-12-28", source: "github.com", served: 2 },
      { day: "2026-12-29", source: "xhs", served: 1 },
    ],
  });
  // the files' counts are for good, the days for a while
  day = "2027-06-01";
  assert.equal(c.report().days.length, 0);
  assert.equal(c.report().files[0].served, 4);
});

test("made-up sources don't fill the table", () => {
  const c = new Counts(database(), () => "2026-12-28");
  c.serve("v0.3.8", "a.exe", "github.com");
  for (let i = 0; i < 1000; i++) c.serve("v0.3.8", "a.exe", `made-up-${i}.example`);
  c.serve("v0.3.8", "a.exe", "github.com");
  const { days, files } = c.report();
  assert.ok(days.length <= 202, `${days.length}`);
  assert.equal(days.find((d) => d.source === "github.com").served, 2);
  assert.equal(files[0].served, 1002);
});
