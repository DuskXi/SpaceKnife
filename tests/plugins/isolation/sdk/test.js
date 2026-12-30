// 每一步的结果用 console.log 说出去，run.mjs 对照。
let line = 0;
const say = (what, data) => console.log(`SKP ${JSON.stringify([line++, what, data]).slice(0, 1900)}`);
const step = async (what, f) => {
  try {
    say(what, await f());
  } catch (e) {
    say(what, `出错 ${e.code ?? e.name}: ${e.message}`);
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const heard = [];
sk.on("command", ({ id }) => heard.push(id));
globalThis.quoted = [];
sk.on("quote", (q) => globalThis.quoted.push(q));
await step("context", async () => {
  const c = await sk.context();
  return { language: c.language, theme: c.theme, dressed: document.documentElement.dataset.theme === c.theme, app: !!c.app.version };
});
await step("has", () => [sk.api, sk.has("net.fetch"), sk.has("net.nothing"), Object.isFrozen(sk), typeof window.fetch]);
await step("tools", async () => (await sk.tools.list()).map((t) => t.name));
await step("tool", async () => (await sk.tools.call("list_scans")).scans?.length ?? "没有 scans");
await step("denied", () => sk.tools.call("list_drives"));
await step("store", async () => {
  await sk.store.set("a", { n: 1 });
  await sk.store.set("b", [2]);
  await sk.store.delete("b");
  return [await sk.store.get("a"), (await sk.store.get("b")) === undefined, await sk.store.keys()];
});
await step("settings", () => sk.settings.get());
await step("endpoint", async () => [(await sk.endpoints.get("server")).reach, await sk.secrets.has("key")]);
await step("json", async () => {
  const r = await sk.net.fetch({ endpoint: "server", path: "echo", body: { q: "问" } });
  const j = await r.json();
  return [r.status, r.ok, r.headers.get("content-type"), j.method, j.type, j.body, j.key];
});
await step("stream", async () => {
  const r = await sk.net.fetch({ endpoint: "server", path: "stream" });
  const times = [];
  let all = "";
  for await (const t of r.body) {
    all += t;
    times.push(performance.now());
  }
  // 真的是一段一段到的，不是攒齐了才给
  return [all, times.length > 3, times.at(-1) - times[0] > 250];
});
await step("abort", async () => {
  const stop = new AbortController();
  const r = await sk.net.fetch({ endpoint: "server", path: "endless", signal: stop.signal });
  setTimeout(() => stop.abort(new Error("够了")), 100);
  try {
    for await (const _ of r.body);
    return "没有停";
  } catch (e) {
    return e.message;
  }
});
await step("many", async () => {
  // 超过限速的由脚本自己排队，一个都不丢
  const t = performance.now();
  const all = await Promise.all(Array.from({ length: 90 }, (_, i) => wait(i * 5).then(() => sk.store.set(`k${i % 7}`, i)).then(() => 1, (e) => e.code)));
  return [all.filter((x) => x === 1).length, all.filter((x) => x === "BUSY").length, performance.now() - t < 8000];
});
await step("much", async () => {
  // 取回的总共超过 32 MB：页面收一条回一声，程序才会接着送
  const value = "x".repeat(900_000);
  await sk.store.set("big", value);
  let all = 0;
  for (let i = 0; i < 45; i++) all += (await sk.store.get("big")).length;
  await sk.store.delete("big");
  return all;
});
await step("toast", () => sk.toast("好了"));
for (let i = 0; i < 40 && !heard.length; i++) await wait(100);
say("command", heard);
say("done", true);
