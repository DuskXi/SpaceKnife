// A stand-in for the program: the other end of the channel under v1.js. The page has the program's own
// v1.js and can't tell the difference. Who answers the tools is up to `tool`: spaceknife-cli in the
// preview (vite.js), answers of your own in tests (testing.js). It runs in Node and in a browser.

export const failure = (code, message) => Object.assign(new Error(message), { code });

/**
 * `tool(name, args, signal)` answers a tool; `send(message)` hands a message to the page; `needs` are
 * the permissions of each tool (generated/needs.json).
 * The rest is what the user has: `permissions` (all but `denied`), `settings`, `secrets`, `endpoints`.
 */
export function createProgram({ tool, send, needs: NEEDS, plugin = { id: "lenny.plugin", version: "0.0.0" }, permissions, settings = {}, secrets = [], endpoints = {}, context = {}, store = new Map(), happened = () => {} }) {
  const allowed = new Set(permissions);
  const calls = new Map(); // under way, by the page's number
  let now = { language: "en", theme: "light", plugin, app: { version: "0.3.8" }, scan: null, ...context };
  let draft = "";
  const basket = new Set(); // paths in the Delete basket
  const need = (all, any = []) => {
    const missing = all.find((p) => !allowed.has(p)) ?? (any.length && !any.some((p) => allowed.has(p)) ? any[0] : null);
    if (missing) throw failure("PERMISSION_DENIED", `the user has not allowed ${missing}`);
  };
  const seen = () => (allowed.has("scan.read") ? now : { ...now, scan: null });

  // what only the window can answer: the preview and the tests have none
  const list = () => ({ items: [...basket].map((path) => ({ path, note: "", kind: "other", files: 1, size_on_disk: 0, size_on_disk_text: "0 B", status: "ready", mine: true })) });
  const own = {
    show: (what) => {
      const { scan_id = "", folder = "", selected = "", filter = "" } = now.scan ?? {};
      const at = { scan_id, folder, selected, filter: what.filter ?? filter, depth: what.depth ?? 5, colors: what.colors ?? null, visual: what.visual ?? null };
      return { done: Object.keys(what), not_done: [], on_screen: at };
    },
    stage_for_deletion: ({ paths }) => {
      const before = basket.size;
      for (const path of [paths].flat()) basket.add(path);
      return { note: "a stand-in: nothing is in a basket", added: basket.size - before, basket: list() };
    },
    deletion_basket: list,
    unstage_own: ({ paths = [...basket] }) => {
      const taken_out = [paths].flat().filter((path) => basket.delete(path));
      return { taken_out, not_there: [paths].flat().filter((path) => !taken_out.includes(path)), not_yours: [], basket: list() };
    },
  };

  const answers = {
    context: seen,
    "tools.list": () => Object.keys(NEEDS).map((name) => ({ name, title: name, description: "", input_schema: {}, read_only: true })),
    "tools.call": ({ name, args = {} }, signal) => {
      const needs = NEEDS[name];
      if (!needs) throw failure("UNKNOWN", `there is no tool "${name}"`);
      need(needs.all, needs.any);
      happened({ tool: name, args });
      return (own[name] ?? ((a) => tool(name, a, signal)))(args);
    },
    "view.reveal": (what) => (need(["scan.read"]), happened({ reveal: what }), null),
    "view.hover": (what) => (need(["scan.read"]), happened({ hover: what }), { shown: 0, why: "not_now" }),
    "net.fetch": () => {
      need(["net"]);
      throw failure("NOT_CONFIGURED", "the stand-in sends nothing: give it an answer of your own (`answers`)");
    },
    "secrets.has": ({ id }) => secrets.includes(id),
    "secrets.ask": ({ id }) => (happened({ ask: id }), null),
    "endpoints.get": ({ id }) => (endpoints[id] ? { host: endpoints[id], reach: "public" } : null),
    "settings.get": () => ({ ...settings }),
    "store.get": ({ key }) => ({ value: store.get(key) ?? null }),
    "store.set": ({ key, value }) => (store.set(key, value), null),
    "store.delete": ({ key }) => (store.delete(key), null),
    "store.keys": () => [...store.keys()],
    "files.part": ({ text }) => (need(["files.save"]), (draft += text), null),
    "files.save": ({ name }) => {
      need(["files.save"]);
      happened({ file: { name, text: draft } });
      draft = "";
      return { saved: true };
    },
    toast: ({ text }) => (happened({ toast: text }), null),
  };

  async function answer({ id, call, args }) {
    const stop = new AbortController();
    calls.set(id, stop);
    try {
      const f = answers[call];
      if (!f) throw failure("UNKNOWN", `there is no "${call}"`);
      const ok = await f(args ?? {}, stop.signal);
      // over a real channel everything is a text: nothing is shared, and what isn't JSON is lost
      if (calls.delete(id)) send({ id, ok: JSON.parse(JSON.stringify(ok ?? null)) });
    } catch (e) {
      if (calls.delete(id)) send({ id, error: { code: e.code ?? "FAILED", message: String(e.message ?? e) } });
    }
  }

  return {
    answers,
    /** The tools that are answered here and don't come to `tool`. */
    own: Object.keys(own),
    /** A message of the page. */
    receive(m) {
      if (m.call) return void answer(m);
      if (m.cancel) {
        calls.get(m.cancel)?.abort();
        calls.delete(m.cancel);
      } else if (m.busy) happened({ busy: m.busy });
      else if (m.idle) happened({ busy: null });
      else if (m.up) happened({ ready: true });
    },
    emit: (event, data) => send({ event, data }),
    /** The user changes something in the window. */
    change(more) {
      now = { ...now, ...more };
      send({ event: "context", data: seen() });
    },
    set(key, value) {
      settings[key] = value;
      send({ event: "settings", data: { ...settings } });
    },
    allow: (p) => allowed.add(p),
    deny: (p) => allowed.delete(p),
    context: seen,
  };
}
