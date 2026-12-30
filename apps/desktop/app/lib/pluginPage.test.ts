// The script a plugin's page uses (crates/sk-core/src/plugins/page/v1.js): how its calls are lined
// up before the program, which takes 8 at a time and keeps the pace itself.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../crates/sk-core/src/plugins/page/${name}`, import.meta.url)), "utf8");
const source = read("v1.js");

interface Message {
  id?: number;
  call?: string;
  args?: unknown;
  cancel?: number;
}
type Call = (name: string, args?: object, o?: { signal?: AbortSignal }) => Promise<unknown>;

/** The script in a page of its own; what it sent, and how to answer it. */
function page() {
  const sent: Message[] = [];
  let receive: (m: object) => void = () => undefined;
  const post = (m: Message) => {
    JSON.stringify(m); // as the bridge does
    sent.push(m);
  };
  const heard: [string, () => void][] = [];
  const window = { __sk: { post, listen: (f: typeof receive) => (receive = f) }, addEventListener: (e: string, f: () => void) => heard.push([e, f]) } as Record<string, unknown>;
  // the keyboard: in the page, and in which field
  const document = { readyState: "complete", documentElement: { dataset: {} as Record<string, string>, lang: "" }, front: false, activeElement: null as object | null, hasFocus: () => document.front };
  const field = (tag: string | null, front = true) => {
    Object.assign(document, { front, activeElement: tag && { isContentEditable: tag === "div", matches: (s: string) => s.split(",")[0] === tag } });
    for (const [e, f] of heard) if (e === (tag ? "focus" : "blur")) f();
  };
  new Function("window", "document", "requestAnimationFrame", source)(window, document, (f: () => void) => setTimeout(f, 16));
  const sk = window.sk as { busy: { set: (b?: object) => void; done: () => void }; ready: () => void; on: (e: string, f: (d: unknown) => void) => void; tools: { call: Call }; context: () => Promise<unknown>; net: { fetch: (o: object) => Promise<{ text: () => Promise<string> }> } };
  const calls = () => sent.filter((m) => m.call === "tools.call");
  // its own first calls (context, settings)
  for (const m of sent.filter((x) => x.id)) receive({ id: m.id, ok: { theme: "dark", language: "en" } });
  return { sk, sent, calls, document, field, event: (event: string, data: unknown) => receive({ event, data }), answer: (id: number) => receive({ id, ok: id }) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("what a page is at", () => {
  it("is said ten times a second at most, the last of it, and that it is drawn", async () => {
    const p = page();
    const said = () => p.sent.filter((m) => "busy" in m || "idle" in m);
    for (let i = 0; i <= 20; i++) p.sk.busy.set({ text: "a", done: i, total: 20 });
    expect(said()).toEqual([{ busy: { text: "a", detail: "", done: 0, total: 20, stop: false, bar: true, typing: false } }]);
    vi.advanceTimersByTime(100);
    expect(said().at(-1)).toMatchObject({ busy: { done: 20 } });
    p.sk.busy.set({ text: "b", done: Number.NaN, show: "icon", stop: true });
    p.sk.busy.done(); // (at once, and what it was at just before is not said any more)
    expect(said()).toHaveLength(3);
    expect(said().at(-1)).toEqual({ idle: 1 });
    p.sk.busy.done();
    vi.advanceTimersByTime(500);
    expect(said()).toHaveLength(3);
    expect(() => p.sk.busy.set({ text: " " })).toThrow(TypeError);
    expect(p.sent).toContainEqual({ drawn: 1 });
    p.sk.ready();
    expect(p.sent.at(-1)).toEqual({ up: 1 });
  });

  it("comes with whether the user can be typing in the page, and again when that changes", async () => {
    const p = page();
    const said = () => (p.sent.filter((m) => "busy" in m) as { busy: { typing: boolean; text: string } }[]).map((m) => m.busy.typing);
    p.field("textarea"); // (at nothing: nothing to say)
    await vi.advanceTimersByTimeAsync(200);
    expect(said()).toEqual([]);
    p.sk.busy.set({ text: "a" });
    expect(said()).toEqual([true]);
    p.field(null);
    await vi.advanceTimersByTimeAsync(200);
    p.field("div");
    await vi.advanceTimersByTimeAsync(200);
    expect(said()).toEqual([true, false, true]);
    p.field("div", false); // the program's own window has the keyboard, this only remembers its field
    await vi.advanceTimersByTimeAsync(200);
    expect(said()).toEqual([true, false, true, false]);
    p.sk.busy.done();
    p.field("textarea");
    await vi.advanceTimersByTimeAsync(200);
    expect(p.sent.at(-1)).toEqual({ idle: 1 });
  });
});

describe("a plugin's calls", () => {
  it("go out eight at a time, the rest as answers come", async () => {
    const p = page();
    const got: unknown[] = [];
    for (let i = 0; i < 20; i++) void p.sk.tools.call(`t${i}`).then((x) => got.push(x));
    expect(p.calls()).toHaveLength(8);
    while (got.length < 20) {
      const next = p.calls()[got.length]!;
      p.answer(next.id!);
      await settle();
      expect(p.calls().length - got.length).toBeLessThanOrEqual(8);
    }
    expect(p.calls()).toHaveLength(20);
  });

  it("are cancelled at once, also while others wait, and make room", async () => {
    const p = page();
    const stop = new AbortController();
    const waiting = new AbortController();
    const ended: string[] = [];
    const call = (name: string, signal?: AbortSignal) => void p.sk.tools.call(name, {}, { signal }).catch(() => ended.push(name));
    call("long", stop.signal);
    for (let i = 0; i < 7; i++) call(`t${i}`);
    call("never sent", waiting.signal);
    call("last");
    waiting.abort(new Error("no"));
    stop.abort(new Error("no"));
    await settle();
    expect(ended.sort()).toEqual(["long", "never sent"]);
    const names = p.calls().map((m) => (m.args as { name: string }).name);
    expect(names).not.toContain("never sent");
    expect(names.at(-1)).toBe("last");
    // the program hears of the one it has to stop, before what takes its place
    const at = p.sent.findIndex((m) => m.cancel);
    expect(p.sent[at]!.cancel).toBe(p.calls()[0]!.id);
    expect(at).toBe(p.sent.length - 2);
  });

  it("need no timer, which hardly runs while nobody sees the page: an answer brings the next", async () => {
    const p = page();
    let done = 0;
    for (let i = 0; i < 200; i++) void p.sk.tools.call("t").then(() => done++);
    for (let n = 0; n < 200; n++) {
      p.sk.busy.set({ text: "a", done: n, total: 200 }); // (what it is at takes no call's place)
      p.answer(p.calls()[n]!.id!);
      await settle();
    }
    expect([done, p.calls().length]).toEqual([200, 200]);
    // that it is over is said without a timer as well
    p.sk.busy.done();
    expect(p.sent.at(-1)).toEqual({ idle: 1 });
  });

  it("fail alone when they can't be said in JSON", async () => {
    const p = page();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    await expect(p.sk.tools.call("t", loop)).rejects.toThrow(TypeError);
    for (let i = 0; i < 8; i++) void p.sk.tools.call("t");
    expect(p.calls()).toHaveLength(8);
  });

  it("dress the page before it goes on with the context", async () => {
    const p = page();
    await settle();
    expect(p.document.documentElement.dataset.theme).toBe("dark");
    const c = p.sk.context();
    p.answer(p.sent.at(-1)!.id!);
    await c;
    expect(p.document.documentElement.dataset.theme).toBe("light");
  });
});

describe("a command", () => {
  it("waits for the page's scripts to listen, and comes once", async () => {
    const p = page();
    p.event("command", { id: "ask" });
    const got: unknown[] = [];
    p.sk.on("command", (d) => got.push(d));
    p.sk.on("command", (d) => got.push(["second", d]));
    await settle();
    expect(got).toEqual([{ id: "ask" }]);
    p.event("command", { id: "again" });
    expect(got).toEqual([{ id: "ask" }, { id: "again" }, ["second", { id: "again" }]]);
  });
});

describe("a request with a long body", () => {
  it("sends it ahead in pieces, one body after the other, no character cut", async () => {
    const p = page();
    vi.advanceTimersByTime(50); // (it has said that it is drawn)
    await settle();
    const from = p.sent.length;
    const body = "x" + "\u{1f600}".repeat(120_000); // a cut after 170 000 would fall into one
    const stop = new AbortController();
    void p.sk.net.fetch({ endpoint: "m", body });
    const gone = p.sk.net.fetch({ endpoint: "m", body: "b".repeat(200_000), signal: stop.signal }).catch((e: Error) => e.message);
    void p.sk.net.fetch({ endpoint: "m", body: "c".repeat(200_000) });
    void p.sk.net.fetch({ endpoint: "m", body: "short" });
    stop.abort(new Error("no"));
    for (let i = from; i < p.sent.length; i++) {
      const m = p.sent[i]!;
      if (m.call === "net.part") p.answer(m.id!);
      for (let j = 0; j < 4; j++) await settle();
      vi.advanceTimersByTime(100);
      for (let j = 0; j < 4; j++) await settle();
    }
    expect(await gone).toBe("no");
    const said = p.sent.slice(from).map((m) => ({ call: m.call, ...(m.args as { body?: string | number; text?: string; parts?: number }) }));
    expect(said.map((m) => [m.call, m.parts ?? m.body])).toEqual([
      ["net.fetch", "short"],
      ["net.part", 1],
      ["net.part", 1],
      ["net.fetch", 1],
      ["net.part", 3],
      ["net.part", 3],
      ["net.fetch", 3],
    ]);
    const parts = said.filter((m) => m.body === 1).map((m) => m.text!);
    expect(parts.join("")).toBe(body);
    expect(parts.every((t) => t.isWellFormed())).toBe(true);
  });
});

describe("what the system would do for a page", () => {
  it("is taken away, and can't be put back: its menu for sharing, voices, floating pictures, the screen's colors", () => {
    class Navigator { share() {} canShare() {} }
    class SpeechSynthesis { speak() {} }
    class Element { requestFullscreen() {} webkitRequestFullscreen() {} webkitRequestFullScreen() {} }
    class HTMLMediaElement { get remote() { return 1; } webkitShowPlaybackTargetPicker() {} play() {} }
    class HTMLVideoElement extends HTMLMediaElement { requestPictureInPicture() {} webkitSetPresentationMode() {} webkitEnterFullscreen() {} webkitEnterFullScreen() {} }
    const names = ["speechSynthesis", "SpeechSynthesisUtterance", "SpeechRecognition", "webkitSpeechRecognition", "documentPictureInPicture", "EyeDropper"];
    const window: Record<string, unknown> = { Navigator, SpeechSynthesis, Element, HTMLMediaElement, HTMLVideoElement, ...Object.fromEntries(names.map((n) => [n, class {}])) };
    window.top = {}; // (a frame inside: there as well)
    const document = { createElement: () => ({ files: [] }) };
    new Function("window", "document", "location", "addEventListener", read("bridge.js"))(window, document, { href: "http://skplugin.x.localhost/" }, () => 0);
    const video = new HTMLVideoElement() as unknown as Record<string, unknown>;
    const gone = [
      ...names.map((n) => [window, n] as const),
      ...["share", "canShare"].map((n) => [new Navigator() as unknown as Record<string, unknown>, n] as const),
      [new SpeechSynthesis() as unknown as Record<string, unknown>, "speak"] as const,
      ...["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"].map((n) => [new Element() as unknown as Record<string, unknown>, n] as const),
      ...["requestPictureInPicture", "webkitSetPresentationMode", "webkitEnterFullscreen", "webkitEnterFullScreen", "remote", "webkitShowPlaybackTargetPicker"].map((n) => [video, n] as const),
    ];
    for (const [of, name] of gone) {
      expect([name, of[name]]).toEqual([name, undefined]);
      expect(() => void (of[name] = 1), name).toThrow(TypeError);
    }
    for (const of of [Navigator.prototype, HTMLVideoElement.prototype]) for (const name of ["share", "requestPictureInPicture"]) if (Object.hasOwn(of, name)) expect(() => Object.defineProperty(of, name, { value: 1 }), name).toThrow(TypeError);
    expect(typeof video.play).toBe("function"); // a page can play what it brings
    expect(window.__sk).toBeUndefined();
  });
});

describe("the clipboard", () => {
  it("can't be read by a page, in no way that asks the user to paste; it can still copy", () => {
    const done: unknown[][] = [];
    class Clipboard { read() {} readText() {} writeText() {} }
    class Document { execCommand(...all: unknown[]) { return done.push([this, ...all]) > 0; } }
    const window: Record<string, unknown> = { Clipboard, Document };
    window.top = {}; // (a frame inside: there as well)
    new Function("window", "document", "location", "addEventListener", read("bridge.js"))(window, { createElement: () => ({ files: [] }) }, { href: "http://skplugin.x.localhost/" }, () => 0);
    const clipboard = new Clipboard() as unknown as Record<string, unknown>;
    expect([clipboard.read, clipboard.readText, typeof clipboard.writeText]).toEqual([undefined, undefined, "function"]);
    expect(() => void (clipboard.readText = 1)).toThrow(TypeError);
    const page = new Document();
    // one that says another name each time it is asked
    let n = 0;
    const sly = { toString: () => (n++ ? "paste" : "copy") };
    for (const name of ["paste", "Paste", "PASTE", "pasteAndMatchStyle", "PasteAsPlainText"]) expect(page.execCommand(name), name).toBe(false);
    expect(done).toEqual([]);
    expect(page.execCommand("insertText", false, "x")).toBe(true);
    expect(page.execCommand(sly)).toBe(true);
    expect(done).toEqual([[page, "insertText", false, "x"], [page, "copy"]]);
    // what the page changes later is not what is used
    const { startsWith, toLowerCase } = String.prototype;
    const { apply } = Reflect;
    try {
      String.prototype.startsWith = () => false;
      String.prototype.toLowerCase = () => "copy";
      Reflect.apply = () => true;
      expect(page.execCommand("paste")).toBe(false);
    } finally {
      Object.assign(String.prototype, { startsWith, toLowerCase });
      Reflect.apply = apply;
    }
    expect(() => void Object.defineProperty(Document.prototype, "execCommand", { value: 1 })).toThrow(TypeError);
  });
});

describe("the page's channel", () => {
  it("counts in bytes and never sends half a character", () => {
    const sent: string[] = [];
    const window: Record<string, unknown> = { ipc: { postMessage: (t: string) => sent.push(t) } };
    window.top = window;
    const quiet = { debug: () => 0, info: () => 0, log: () => 0, warn: () => 0, error: () => 0 };
    const document = { createElement: () => ({ files: [] }) };
    new Function("window", "document", "location", "addEventListener", "setInterval", "console", read("bridge.js"))(window, document, { href: "http://skplugin.x.localhost/" }, () => 0, () => 0, quiet);
    const { post } = window.__sk as { post: (m: unknown) => void };
    const said = (m: unknown) => (post(m), JSON.parse(sent.at(-1)!) as unknown);
    expect(said({ a: "x\ud83dy\udc00" })).toEqual({ a: "x\ufffdy\ufffd" });
    // a text about one is just a text
    const about = { a: "\\ud83d \\\\ud83d \u{1f600}" };
    expect(said(about)).toEqual(about);
    // what comes is said to have come, some together: the program sends only so much without that
    vi.useFakeTimers();
    const heard: unknown[] = [];
    (window.__sk as { listen: (f: (m: unknown) => void) => void }).listen((m) => heard.push(m));
    const come = window.__skReceive as (text: string) => void;
    come('{"event":"a","n":"1f"}');
    come('{"event":"b","n":"2f"}');
    expect(heard).toEqual([{ event: "a" }, { event: "b" }]);
    const count = sent.length;
    vi.advanceTimersByTime(60);
    expect(sent.slice(count).map((t) => JSON.parse(t) as unknown)).toEqual([{ got: ["1f", "2f"] }]);
    post({ a: "x".repeat(1_000_000) });
    const before = sent.length;
    expect(() => post({ a: "好".repeat(400_000) })).toThrow(RangeError);
    expect(sent).toHaveLength(before);
  });
});
