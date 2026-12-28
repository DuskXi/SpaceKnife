// The script a plugin's page uses (crates/sk-core/src/plugins/page/v1.js): how its calls are lined
// up before the program, which takes 8 at a time and 50 messages a second.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(fileURLToPath(new URL("../../../../crates/sk-core/src/plugins/page/v1.js", import.meta.url)), "utf8");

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
  const window = { __sk: { post, listen: (f: typeof receive) => (receive = f) } } as Record<string, unknown>;
  const document = { documentElement: { dataset: {} as Record<string, string>, lang: "" } };
  new Function("window", "document", source)(window, document);
  const sk = window.sk as { tools: { call: Call }; context: () => Promise<unknown> };
  const calls = () => sent.filter((m) => m.call === "tools.call");
  // its own first calls (context, settings)
  for (const m of sent.filter((x) => x.id)) receive({ id: m.id, ok: { theme: "dark", language: "en" } });
  return { sk, sent, calls, document, answer: (id: number) => receive({ id, ok: id }) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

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

  it("stay below the program's quota", async () => {
    const p = page();
    let done = 0;
    for (let i = 0; i < 200; i++) void p.sk.tools.call("t").then(() => done++);
    const answerAll = async () => {
      for (let n = -1; n !== done; ) {
        n = done;
        for (const m of p.calls().slice(done, done + 8)) p.answer(m.id!);
        await settle();
      }
    };
    await answerAll();
    expect(p.sent.length).toBeLessThanOrEqual(63); // 60, the script's own two calls and `ready`
    vi.advanceTimersByTime(1000);
    await answerAll();
    expect(p.sent.length).toBeLessThanOrEqual(93);
    for (let i = 0; i < 10 && done < 200; i++) {
      vi.advanceTimersByTime(1000);
      await answerAll();
    }
    expect(done).toBe(200);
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
