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
  // the one that opened the page may come before its scripts listen
  const unheard = { command: [], quote: [] };
  const KEPT = { command: 8, quote: 5 };
  const emit = (event, data) => {
    if (event === "context" || event === "settings") last[event] = data;
    if (event in unheard && !listeners.get(event)?.size) return void (unheard[event].length < KEPT[event] && unheard[event].push(data));
    for (const f of [...(listeners.get(event) ?? [])]) {
      try {
        f(data);
      } catch (e) {
        console.error(e);
      }
    }
  };

  // The program works on 8 calls at a time and keeps the pace itself, 50 a second: what is more waits
  // here for an answer, and no timer, which hardly runs while nobody sees the page.
  const AT_ONCE = 8;
  let open = 0; // calls sent, their answers not here yet
  const later = [];
  const flush = () => {
    while (open < AT_ONCE && later.length) {
      const c = later.shift();
      try {
        c.sent = true;
        open++;
        channel.post(c.message);
      } catch (e) {
        c.failed(e instanceof RangeError ? new SkError("TOO_LARGE", e.message) : e); // or nothing JSON can say
      }
    }
  };

  let ids = 0;
  const calls = new Map();
  /** Calls the program; `onPart` gets what comes before the answer. */
  const call = (name, args = {}, { signal, onPart } = {}) =>
    new Promise((done, failed) => {
      if (signal?.aborted) return failed(signal.reason);
      const id = ++ids;
      const over = (f) => (x) => {
        if (!calls.delete(id)) return;
        signal?.removeEventListener("abort", stop);
        if (c.sent) open--;
        f(x);
        flush();
      };
      const c = { message: { id, call: name, args }, sent: false, done: over(done), failed: over(failed), onPart };
      const stop = () => {
        if (c.sent) channel.post({ cancel: id });
        else later.splice(later.indexOf(c), 1);
        c.failed(signal.reason);
      };
      calls.set(id, c);
      signal?.addEventListener("abort", stop, { once: true });
      later.push(c);
      flush();
    });

  channel.listen((m) => {
    if (m.event) return emit(m.event, m.data);
    if (m.look) return wear(m.look);
    const c = calls.get(m.id);
    if (!c) return;
    if ("part" in m) c.onPart?.(m.part);
    else if (m.error) c.failed(new SkError(m.error.code, m.error.message));
    else c.done(m.ok);
  });

  const PIECE = 170_000; // six bytes each at worst: \u0000
  /** Sends a text in pieces that fit a message, no character cut in two, each when the program has
   *  answered the one before: it answers at 10 MB a second, as the window closes a page that sends
   *  more than 16. */
  const inPieces = async (text, send) => {
    for (let i = 0, end; ; i = end) {
      end = Math.min(text.length, i + PIECE);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last < 0xdc00) end--;
      await send(text.slice(i, end));
      if (end >= text.length) return;
    }
  };

  // ---------------------------------------------------------------- requests

  let bodies = 0;
  let ahead = Promise.resolve(); // the long bodies go one after the other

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
      const send = async () => {
        const { body: long, ...rest } = args;
        if (!(long?.length > PIECE)) return call("net.fetch", args, { signal: stop.signal, onPart });
        // a long one goes ahead of its request, in pieces
        const before = ahead;
        let sent;
        ahead = new Promise((r) => (sent = r));
        await before;
        try {
          const parts = ++bodies;
          await inPieces(long, (text) => call("net.part", { body: parts, text }, { signal: stop.signal }));
          return call("net.fetch", { ...rest, parts }, { signal: stop.signal, onPart });
        } finally {
          sent();
        }
      };
      send().then(() => finish(null), finish);
    });

  // ---------------------------------------------------------------- files

  let saving = Promise.resolve();
  /** The user chooses where to save a text file (20 MB at most); whether it was saved. */
  const save = ({ name, text }) => {
    const run = async () => {
      await inPieces(text, (piece) => call("files.part", { text: piece }));
      return (await call("files.save", { name })).saved;
    };
    const r = saving.then(run, run);
    saving = r.catch(() => undefined);
    return r;
  };

  // ---------------------------------------------------------------- at work

  let news; // what the program doesn't know yet
  let pause = 0;
  let said = "null"; // what it was told last
  /** Ten times a second at most, the last of it. */
  const tell = () => {
    pause = 0;
    if (news === undefined) return;
    const now = JSON.stringify(news);
    if (now !== said) channel.post(news ? { busy: news } : { idle: 1 });
    [news, said] = [undefined, now];
    pause = setTimeout(tell, 100);
  };
  const report = (b) => {
    news = b;
    // (that it is over doesn't wait: a timer may take a minute)
    if (!pause || !b) (clearTimeout(pause), tell());
  };
  const count = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
  /** Whether the user can be typing here: the program lets the page stay where it is then. */
  const typing = () => {
    let at = document.hasFocus() ? document.activeElement : null;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return !!at && (at.isContentEditable || at.matches("textarea, input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range], [type=color], [type=file])"));
  };
  let at = null; // what it is at
  for (const e of ["focus", "blur"]) window.addEventListener(e, () => at && setTimeout(() => at && report({ ...at, typing: typing() })), true);
  const busy = {
    /** Says what the page is at: `{ text, detail, done, total, stop, show }`. The program shows it,
     *  over the page's place while that has nothing to show yet, else in a bar; with `show: "icon"`
     *  only at the plugin's icon. No `total` while that isn't known. With `stop` the user can stop
     *  it: that comes as the event `stop`. */
    set({ text, detail = "", done, total, stop = false, show = "bar" } = {}) {
      if (typeof text !== "string" || !text.trim()) throw new TypeError("sk.busy.set needs a text: what the page is at");
      at = { text: text.slice(0, 400), detail: String(detail ?? "").slice(0, 1200), done: count(done), total: count(total), stop: !!stop, bar: show !== "icon" };
      report({ ...at, typing: typing() });
    },
    /** It is over, however it ended. */
    done: () => report((at = null)),
  };

  const sk = {
    /** The version of this interface. */
    api: 1,
    SkError,
    /** Whether this program has something: `sk.has("net.fetch")`. */
    has: (name) => name.split(".").reduce((o, k) => o?.[k], sk) !== undefined,
    /** Calls `f` with the data of every `event` (context, settings, command, quote, stop); returns what
     *  stops it. `context` and `settings` that are known already come at once. */
    on(event, f) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(f);
      if (event in last) queueMicrotask(() => listeners.get(event).has(f) && f(last[event]));
      if (event in unheard) for (const data of unheard[event].splice(0)) queueMicrotask(() => f(data));
      return () => void listeners.get(event).delete(f);
    },
    context: () =>
      call("context").then((c) => {
        dress(c); // before the page goes on with it
        return c;
      }),
    tools: {
      list: () => call("tools.list"),
      call: (name, args = {}, { signal } = {}) => call("tools.call", { name, args }, { signal }),
    },
    view: {
      reveal: ({ scan_id, path }) => call("view.reveal", { scan_id, path }),
      /** Changes what the user sees, as the tool `show` does; what was done, and what not. */
      show: (what = {}) => call("tools.call", { name: "show", args: what }),
      /** What the pointer is on here lights up there, for as long as it is; null when it leaves.
          One of `{ paths }`, `{ class_id }`, `{ filter }`; with `color` (`#rrggbb`) the bands have
          the colour it has here. Answers `{ shown, nearest, outside }`, or `{ shown: 0, why }`. */
      hover: (what = null) => call("view.hover", what),
    },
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
    busy,
    /** There is something to see: for a page whose manifest says `waits = true`. */
    ready: () => {
      channel.post({ up: 1 });
    },
  };
  for (const v of Object.values(sk)) if (typeof v === "object") Object.freeze(v);
  Object.defineProperty(window, "sk", { value: Object.freeze(sk), writable: false, configurable: false });

  // the theme and the language, for v1.css and the page's own styles
  const dress = (c) => {
    document.documentElement.dataset.theme = c.theme === "dark" ? "dark" : "light";
    document.documentElement.lang = c.language;
  };
  // What the user has set themselves: their accent, colours of file classes, less motion. After v1.css,
  // so it comes before that, and in :where(), so what the page says itself comes before both.
  let own;
  const wear = ({ accent, light, dark, calm }) => {
    const { dataset } = document.documentElement;
    const mark = (name, value) => (value ? (dataset[name] = value) : delete dataset[name]);
    mark("accent", accent);
    mark("motion", calm && "less");
    const block = (where, all) => `:where(${where}) { ${Object.entries(all).map(([name, value]) => `--sk-${name}: ${value};`).join(" ")} }`;
    if (!own) document.adoptedStyleSheets = [...document.adoptedStyleSheets, (own = new CSSStyleSheet())];
    own.replaceSync(`${block(":root", light)}\n${block('[data-theme="dark"]', dark)}`);
  };
  sk.on("context", dress);
  sk.context().then((c) => "context" in last || emit("context", c), () => {});
  sk.settings.get().then((s) => "settings" in last || emit("settings", s), () => {});
  channel.post({ ready: 1 });
  // drawn once: until then the program shows that it is loading
  const drawn = () => requestAnimationFrame(() => requestAnimationFrame(() => channel.post({ drawn: 1 })));
  if (document.readyState === "complete") drawn();
  else addEventListener("load", drawn, { once: true });
})();
