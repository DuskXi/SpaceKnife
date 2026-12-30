// `sk` for tests (vitest with jsdom, or any page): the program's own v1.js, so that what it does about
// the order of things, limits and cancelling is as it is there, and below it a stand-in with your answers.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "smol-toml";
import { createProgram, failure } from "./program.js";

export { failure };

// (not import.meta.url as a base: in jsdom URL is the page's own)
const own = (name) => readFileSync(resolve(import.meta.dirname, "generated", name), "utf8");
const V1 = own("v1.js");
const NEEDS = JSON.parse(own("needs.json"));

export function standIn({ answers = {}, scan = {}, language = "en", theme = "light", permissions, settings = {}, secrets, endpoints, store = {} } = {}) {
  const manifest = existsSync("plugin.toml") ? parse(readFileSync("plugin.toml", "utf8")) : {};
  const happened = [];
  let hear = () => {};
  let closed = false;
  const program = createProgram({
    needs: NEEDS,
    // the answers take their time, as they do in the program: what a test finds at once, it finds by luck
    send: (m) => setTimeout(() => closed || hear(m), 0),
    happened: (h) => happened.push(h),
    tool: (name, args, signal) => {
      if (!(name in answers)) throw failure("FAILED", `the test has no answer for ${name}: standIn({ answers: { ${name}: … } })`);
      const a = answers[name];
      return typeof a === "function" ? a(args, signal) : a;
    },
    plugin: { id: manifest.id ?? "me.plugin", version: manifest.version ?? "0.0.0" },
    permissions: permissions ?? manifest.permissions?.map((p) => p.use) ?? [],
    settings: { ...Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default])), ...settings },
    secrets,
    endpoints,
    store: new Map(Object.entries(store)),
    context: { language, theme, scan: scan && { scan_id: "scan-1", folder: "S:\\", selected: "", filter: "", filter_syntax: "skf", ...scan } },
  });

  // v1.js puts `sk` where it can't be replaced; here that is a window of its own, and the next test has another
  const timers = [];
  const heard = [];
  const window = {
    __sk: { post: (m) => program.receive(JSON.parse(JSON.stringify(m))), listen: (f) => (hear = f) },
    addEventListener: (...a) => (heard.push(a), globalThis.addEventListener?.(...a)),
  };
  const every = (...a) => timers[timers.push(setInterval(...a)) - 1];
  new Function("window", "setInterval", V1)(window, every);
  globalThis.sk = window.sk;

  return {
    sk: window.sk,
    happened,
    called: (name) => happened.filter((h) => h.tool && (!name || h.tool === name)),
    change: program.change,
    set: program.set,
    command: (id) => program.emit("command", { id }),
    quote: (what) => program.emit("quote", what),
    stop: () => program.emit("stop"),
    allow: program.allow,
    deny: program.deny,
    close() {
      closed = true;
      timers.forEach(clearInterval);
      for (const a of heard) globalThis.removeEventListener?.(...a);
      if (globalThis.sk === window.sk) delete globalThis.sk;
    },
  };
}
