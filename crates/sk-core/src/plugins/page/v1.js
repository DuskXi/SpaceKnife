// SpaceKnife's plugin interface, version 1: <script src="/_sk/v1.js"></script> gives the page `sk`
// (docs/plugins.md, section 5; types and examples: plugin-sdk/). Everything here goes over
// window.__sk as texts; what a plugin may do is decided at the other end, not here.
"use strict";
(() => {
  const channel = window.__sk;
  if (!channel || window.sk) return;

  /** What a call failed with: `code` is PERMISSION_DENIED, BUSY, NOT_CONFIGURED, NET_FAILED … */
  class SkError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "SkError";
      this.code = code;
    }
  }

  const listeners = new Map();
  const last = {}; // the last data of `context` and `settings`: one that comes later hears it too
  const emit = (event, data) => {
    if (event === "context" || event === "settings") last[event] = data;
    for (const f of [...(listeners.get(event) ?? [])]) {
      try {
        f(data);
      } catch (e) {
        console.error(e);
      }
    }
  };

  // the program takes 50 messages a second (a few more at once): wait here instead of there
  let room = 60;
  const waiting = [];
  const post = (m) => {
    if (room > 0 && !waiting.length) {
      room--;
      channel.post(m);
    } else waiting.push(m);
  };
  setInterval(() => {
    room = Math.min(60, room + 4);
    while (room > 0 && waiting.length) {
      room--;
      channel.post(waiting.shift());
    }
  }, 100);

  let ids = 0;
  const calls = new Map();
  /** Calls the program; `onPart` gets what comes before the answer. */
  const call = (name, args = {}, { signal, onPart } = {}) =>
    new Promise((done, failed) => {
      if (signal?.aborted) return failed(signal.reason);
      const id = ++ids;
      const stop = () => {
        calls.delete(id);
        post({ cancel: id });
        failed(signal.reason);
      };
      const over = (f) => (x) => {
        signal?.removeEventListener("abort", stop);
        calls.delete(id);
        f(x);
      };
      calls.set(id, { done: over(done), failed: over(failed), onPart });
      signal?.addEventListener("abort", stop, { once: true });
      try {
        post({ id, call: name, args });
      } catch (e) {
        over(failed)(e);
      }
    });

  channel.listen((m) => {
    if (m.event) return emit(m.event, m.data);
    const c = calls.get(m.id);
    if (!c) return;
    if ("part" in m) c.onPart?.(m.part);
    else if (m.error) c.failed(new SkError(m.error.code, m.error.message));
    else c.done(m.ok);
  });

  // ---------------------------------------------------------------- requests

  /** A request sent by the program, to one of the manifest's endpoints. Resolves with the answer's
   *  head; `body` gives its text piece by piece as it comes, `text()` and `json()` the whole. */
  const fetch = ({ endpoint, path = "", method, headers = {}, body, signal }) =>
    new Promise((head, noHead) => {
      const pieces = [];
      let wake = null;
      let end = null; // { error } once it is over
      const stop = new AbortController();
      const abort = () => stop.abort(signal.reason);
      if (signal?.aborted) return noHead(signal.reason);
      signal?.addEventListener("abort", abort, { once: true });
      const finish = (error) => {
        signal?.removeEventListener("abort", abort);
        end = { error };
        noHead(error ?? new SkError("NET_FAILED", "no answer"));
        wake?.();
      };
      let taken = false;
      const read = async function* () {
        if (taken) throw new TypeError("the body has been read already");
        taken = true;
        try {
          for (;;) {
            if (pieces.length) yield pieces.shift();
            else if (end) {
              if (end.error) throw end.error;
              return;
            } else await new Promise((r) => (wake = r));
          }
        } finally {
          if (!end) stop.abort(new SkError("CANCELLED", "the body was not read to its end"));
        }
      };
      const text = async () => {
        let all = "";
        for await (const t of read()) all += t;
        return all;
      };
      const onPart = (p) => {
        if ("text" in p) {
          pieces.push(p.text);
          wake?.();
          return;
        }
        const h = new Map(p.headers);
        head({
          status: p.status,
          ok: p.status >= 200 && p.status < 300,
          headers: { get: (n) => h.get(String(n).toLowerCase()) ?? null, has: (n) => h.has(String(n).toLowerCase()), [Symbol.iterator]: () => h[Symbol.iterator]() },
          body: { [Symbol.asyncIterator]: read },
          text,
          json: async () => JSON.parse(await text()),
        });
      };
      const args = { endpoint, path, method: method ?? (body === undefined ? "GET" : "POST"), headers: { ...headers } };
      if (body !== undefined) {
        const plain = typeof body === "string";
        args.body = plain ? body : JSON.stringify(body);
        if (!plain && !Object.keys(headers).some((n) => n.toLowerCase() === "content-type")) args.headers["content-type"] = "application/json";
      }
      call("net.fetch", args, { signal: stop.signal, onPart }).then(() => finish(null), finish);
    });

  // ---------------------------------------------------------------- files

  let saving = Promise.resolve();
  /** The user chooses where to save a text file (20 MB at most); whether it was saved. */
  const save = ({ name, text }) => {
    const run = async () => {
      // in pieces that fit a message
      for (let i = 0; i < text.length || i === 0; i += 200_000) await call("files.part", { text: text.slice(i, i + 200_000) });
      return (await call("files.save", { name })).saved;
    };
    const r = saving.then(run, run);
    saving = r.catch(() => undefined);
    return r;
  };

  const sk = {
    /** The version of this interface. */
    api: 1,
    SkError,
    /** Whether this program has something: `sk.has("net.fetch")`. */
    has: (name) => name.split(".").reduce((o, k) => o?.[k], sk) !== undefined,
    /** Calls `f` with the data of every `event` (context, settings, command); returns what stops
     *  it. `context` and `settings` that are known already come at once. */
    on(event, f) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(f);
      if (event in last) queueMicrotask(() => listeners.get(event).has(f) && f(last[event]));
      return () => void listeners.get(event).delete(f);
    },
    context: () => call("context"),
    tools: {
      list: () => call("tools.list"),
      call: (name, args = {}, { signal } = {}) => call("tools.call", { name, args }, { signal }),
    },
    view: { reveal: ({ scan_id, path }) => call("view.reveal", { scan_id, path }) },
    net: { fetch },
    endpoints: { get: (id) => call("endpoints.get", { id }), ask: (id) => call("secrets.ask", { id }) },
    secrets: { has: (id) => call("secrets.has", { id }), ask: (id) => call("secrets.ask", { id }) },
    store: {
      get: async (key) => (await call("store.get", { key })).value ?? undefined,
      set: (key, value) => call("store.set", { key, value: value ?? null }),
      delete: (key) => call("store.delete", { key }),
      keys: () => call("store.keys"),
    },
    settings: { get: () => call("settings.get") },
    files: { save },
    toast: (text) => call("toast", { text: String(text) }),
  };
  for (const v of Object.values(sk)) if (typeof v === "object") Object.freeze(v);
  Object.defineProperty(window, "sk", { value: Object.freeze(sk), writable: false, configurable: false });

  // the theme and the language, for v1.css and the page's own styles
  const dress = (c) => {
    document.documentElement.dataset.theme = c.theme === "dark" ? "dark" : "light";
    document.documentElement.lang = c.language;
  };
  sk.on("context", dress);
  sk.context().then((c) => "context" in last || emit("context", c), () => {});
  sk.settings.get().then((s) => "settings" in last || emit("settings", s), () => {});
  channel.post({ ready: 1 });
})();
