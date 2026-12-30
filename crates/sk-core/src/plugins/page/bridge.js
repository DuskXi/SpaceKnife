// Put into every frame of a plugin's page by the web view before anything of the plugin's runs
// (sk_core::plugins::page BRIDGE). It takes away the interfaces that reach the network (what really
// stops them is the content policy and the web view's settings), the files dropped on the page and
// what the system would do for it, and makes the page's one channel to the program, window.__sk.
"use strict";
(() => {
  // the program's own page that tries the walls (check.html) keeps everything
  if (["skplugin://check.localhost/", "http://skplugin.check.localhost/"].includes(location.href.split("#")[0])) return;
  const lock = (o, name, value) => Object.defineProperty(o, name, { value, writable: false, configurable: false, enumerable: false });

  // files dropped on the page would hand it their contents
  for (const type of ["dragenter", "dragover", "drop"]) {
    addEventListener(type, (e) => {
      if (![...(e.dataTransfer?.types ?? [])].includes("Files")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      e.dataTransfer.dropEffect = "none";
    }, true);
  }

  // `document.open()` takes every listener off the window, those above and the shell's too
  for (const of of [window.Document, window.HTMLDocument]) {
    for (const name of ["open", "write", "writeln"]) {
      try {
        lock(of.prototype, name, undefined);
      } catch {}
    }
  }
  // and should a file get here all the same (dropped, pasted, into a file box), no way leads to it
  const nothing = Object.assign(document.createElement("input"), { type: "file" }).files; // an empty list
  const give = (of, name, value) => {
    try {
      Object.defineProperty(of.prototype, name, { get: () => value, set: () => undefined, configurable: false, enumerable: true });
    } catch {}
  };
  give(window.DataTransfer, "files", nothing);
  give(window.HTMLInputElement, "files", nothing);
  give(window.HTMLInputElement, "webkitEntries", Object.freeze([]));
  give(window.FormDataEvent, "formData", undefined);
  for (const name of ["getAsFile", "webkitGetAsEntry", "getAsEntry", "getAsFileSystemHandle"]) {
    try {
      lock(window.DataTransferItem.prototype, name, undefined);
    } catch {}
  }

  for (const name of ["FormData", "RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCRtpSender", "RTCRtpReceiver", "RTCIceTransport", "WebTransport", "fetch", "XMLHttpRequest", "WebSocket", "EventSource"]) {
    try {
      lock(window, name, undefined);
    } catch {}
  }

  // What the system does for a page, past the page's own walls: its menu for sharing; voices, some of
  // which are somebody's server; a picture that floats over other programs, or on another screen; all of
  // the screen (each web view has it switched off as well); the color of any point of it
  for (const [of, names] of [
    [window, ["speechSynthesis", "SpeechSynthesisUtterance", "SpeechRecognition", "webkitSpeechRecognition", "documentPictureInPicture", "EyeDropper"]],
    [window.Navigator?.prototype, ["share", "canShare"]],
    [window.SpeechSynthesis?.prototype, ["speak"]],
    [window.Element?.prototype, ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"]],
    [window.HTMLVideoElement?.prototype, ["requestPictureInPicture", "webkitSetPresentationMode", "webkitEnterFullscreen", "webkitEnterFullScreen"]],
    [window.HTMLMediaElement?.prototype, ["remote", "webkitShowPlaybackTargetPicker"]],
    [window.Clipboard?.prototype, ["read", "readText"]],
  ]) {
    for (const name of of ? names : []) {
      try {
        lock(of, name, undefined);
      } catch {}
    }
  }

  // The clipboard has what the user copied elsewhere, a password too. When a page wants to read it after
  // a click, WebKit puts a button "Paste" right under the pointer: one more click, of a double click say,
  // and the page has it. Above is the interface for that, this the old way. (What the user pastes by
  // themselves comes all the same, and a page can still copy.)
  const { apply } = Reflect; // (kept: the page can change its own later)
  const [lower, begins] = ["".toLowerCase, "".startsWith];
  const command = window.Document?.prototype.execCommand;
  if (command) {
    lock(window.Document.prototype, "execCommand", function execCommand(name, ...more) {
      const text = `${name}`; // (once: an object could be another name the second time)
      return !apply(begins, apply(lower, text, []), ["paste"]) && apply(command, this, [text, ...more]);
    });
  }

  // from here on the page's own frame only: no other one gets a channel
  if (window !== window.top) return;
  const native = window.skPlugin?.post // the Electron shell's preload
    ?? ((ipc) => ipc && ((text) => ipc.postMessage(text)))(window.ipc); // wry
  if (!native || Object.hasOwn(window, "__sk")) return;
  const MAX = 1 << 20;
  const post = (message) => {
    let text = JSON.stringify(message);
    // half a character (an odd file name, a text cut in two) is nothing the other end can read
    if (text.includes("\\ud")) text = text.replace(/\\(?:u(d[89a-f][0-9a-f]{2})|[^])/g, (all, half) => (half ? "\\ufffd" : all));
    // counted as the other end does, in bytes
    if (text.length > MAX / 3 && new TextEncoder().encode(text).length > MAX) throw new RangeError("a message to SpaceKnife can't be longer than 1 MB");
    native(text);
  };
  let receive = null;
  const early = [];
  lock(window, "__sk", Object.freeze({
    post,
    /** Who gets the program's messages (one receiver; those that came before it, first). */
    listen(f) {
      receive = f;
      for (const m of early.splice(0)) f(m);
    },
  }));
  // each message has a number; the program sends no more when too many of them weren't taken
  let got = [];
  const took = () => {
    const numbers = got.splice(0);
    if (numbers.length) post({ got: numbers });
  };
  // the program calls this with a JSON text
  lock(window, "__skReceive", (text) => {
    const m = JSON.parse(text);
    if (m.n) {
      if (!got.length) setTimeout(took, 50); // some together: they are messages too
      got.push(m.n);
      delete m.n;
    }
    if ("ping" in m) return post({ pong: m.ping });
    if (receive) receive(m);
    else if (early.length < 100) early.push(m);
  });
  window.skPlugin?.listen?.(window.__skReceive);

  // what the page prints is shown on the plugins page (docs/plugins.md, section 14)
  let printed = 0;
  setInterval(() => (printed = 0), 1000);
  const say = (level, args) => {
    if (++printed > 20) return;
    const one = (a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack || String(a);
      try {
        return JSON.stringify(a) ?? String(a);
      } catch {
        return String(a);
      }
    };
    post({ log: { level, text: args.map(one).join(" ").slice(0, 2000) } });
  };
  for (const level of ["debug", "info", "log", "warn", "error"]) {
    const old = console[level];
    console[level] = (...args) => {
      old.apply(console, args);
      try {
        say(level === "log" ? "info" : level, args);
      } catch {}
    };
  }
  addEventListener("error", (e) => say("error", [e.error ?? e.message ?? "error"]));
  // a script or style that doesn't load tells nobody else, and then there may be nothing to see at all
  addEventListener("error", (e) => {
    const from = ["SCRIPT", "LINK"].includes(e.target?.tagName) && (e.target.src || e.target.href);
    if (from) say("error", [`${new URL(from).pathname.slice(1)} did not load`]);
  }, true);
  addEventListener("unhandledrejection", (e) => say("error", ["unhandled:", e.reason]));

  // keys that belong to the window, while the focus is in here: the page may use Escape itself
  addEventListener("keydown", (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const key =
      e.altKey ? null
      : k === "f6" ? "leave"
      : !ctrl ? null
      : k === "tab" ? (e.shiftKey ? "previous" : "next")
      : e.shiftKey ? null
      : k === "k" ? "palette"
      : k === "w" ? "close"
      : null;
    if (!key) return;
    e.preventDefault();
    post({ key });
  }, true);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) post({ key: "leave" });
  });
})();
