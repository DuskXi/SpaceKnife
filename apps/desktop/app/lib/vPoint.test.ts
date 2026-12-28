// @vitest-environment happy-dom
// Rows that light their blocks (UI-VZ-38): when the picture is asked about, what is lit when, and
// that the light goes with the pointer, the keyboard and the row.

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, withDirectives } from "vue";

import type { ViewLit, ViewLitParams } from "@/protocol/generated";
import { type AppState, get, resetState, set, type ViewData } from "@/state/store";

const none: ViewLit = { generation: 1, nodes: [], inside: [], levels: 5, outside: 0, missing: 0, total: 0, seen: 0 };
/** what the backend finds, by the node, class or tag asked for */
let found: (p: ViewLitParams) => ViewLit | Promise<ViewLit> = () => none;
const lit = vi.fn(async (p: ViewLitParams) => found(p));
vi.mock("@/state/actions", async (orig) => ({ ...(await orig<typeof import("@/state/actions")>()), call: (_m: string, p: ViewLitParams) => lit(p) }));
const { AGAIN_MS, PASS_MS } = await import("@/state/pointAt");
const { vPoint } = await import("./vPoint");
type Point = import("./vPoint").Point;

const List = defineComponent({
  props: { rows: { type: Array as () => { id: string; p: Point }[], required: true }, group: { type: Object as () => Point, default: null } },
  setup: (props) => () => withDirectives(h("div", { id: "group" }, props.rows.map((r) => withDirectives(h("button", { id: r.id, key: r.id }, r.id), [[vPoint, r.p]]))), [[vPoint, props.group]]),
});
const row = (n: number, more: object = {}) => ({ id: `r${n}`, p: { view: "v1", nodes: [n], generation: 1, color: "#112233", ...more } });
const picture = (seq: number) => set({ views: { v1: { frame: { info: { seq, generation: 1 } }, info: { seq, generation: 1 } } as unknown as ViewData } as unknown as AppState["views"] });
const hint = () => get().views.v1?.hint;

let w: ReturnType<typeof mount>;
const at = (id: string) => w.find(`#${id}`).element;
/** the pointer goes from one element to another */
async function move(from: string | null, to: string | null): Promise<void> {
  if (from) at(from).dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: to ? at(to) : document.body }));
  if (to) at(to).dispatchEvent(new MouseEvent("mouseenter"));
  await flushPromises();
}
async function wait(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
}

let clock = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.advanceTimersByTime((clock += 10_000)); // (every clock begins at 0: long after the test before)
  resetState();
  set({ settings: { values: {} } as never });
  picture(1);
  lit.mockClear();
  found = (p) => ({ ...none, nodes: [...(p.nodes ?? [])], total: 10, seen: 10 });
  w = mount(List, { props: { rows: [row(1), row(2), row(3)] }, attachTo: document.body });
});
afterEach(async () => {
  await move(null, null);
  w.unmount();
  vi.useRealTimers();
});

describe("a row that is pointed at", () => {
  it("lights its blocks after a moment, in its colour, and nothing when it leaves", async () => {
    await move(null, "r1");
    await wait(PASS_MS - 5);
    expect([hint(), lit.mock.calls.length]).toEqual([undefined, 0]);
    await wait(10);
    expect(hint()).toMatchObject({ generation: 1, nodes: [1], color: "#112233" });
    expect(hint()!.by).toBeUndefined();
    await move("r1", null);
    expect(hint()).toBeUndefined();
  });

  it("asks for nothing while the pointer only passes over the list", async () => {
    let from: string | null = null;
    for (const id of ["r1", "r2", "r3", "r2", "r1"]) {
      await move(from, id);
      await wait(20);
      from = id;
    }
    await move(from, null);
    await wait(1000);
    expect([lit.mock.calls.length, hint()]).toEqual([0, undefined]);
  });

  it("doesn't take a list drawn again under the pointer for another row", async () => {
    await move(null, "r1");
    await wait(PASS_MS);
    await move("r1", null);
    await wait(1000);
    lit.mockClear();
    await move(null, "r2");
    await w.setProps({ rows: [row(1), row(2), row(3)] }); // (the row looks different with the pointer on it)
    await wait(20);
    await move("r2", null);
    await wait(1000);
    expect([lit.mock.calls.length, hint()]).toEqual([0, undefined]);
  });

  it("goes on from row to row at once, without a dark moment, over a gap too", async () => {
    await move(null, "r1");
    await wait(PASS_MS);
    let release = () => {};
    found = (p) => new Promise((ok) => (release = () => ok({ ...none, nodes: [...p.nodes!], total: 1, seen: 1 })));
    await move("r1", "r2");
    expect(hint()).toMatchObject({ nodes: [1] }); // the last one, till this one is known
    release();
    await flushPromises();
    expect(hint()).toMatchObject({ nodes: [2] });
    await move("r2", null);
    await wait(30);
    await move(null, "r3");
    expect(lit).toHaveBeenCalledTimes(3); // (asked at once)
    release();
    await flushPromises();
    expect(hint()).toMatchObject({ nodes: [3] });
  });

  it("takes no answer to an earlier row, nor one that comes when the pointer has gone", async () => {
    const answers: (() => void)[] = [];
    found = (p) => new Promise((ok) => answers.push(() => ok({ ...none, nodes: [...p.nodes!], total: 1, seen: 1 })));
    await move(null, "r1");
    await wait(PASS_MS);
    await move("r1", "r2");
    await wait(PASS_MS);
    answers[1]!();
    await flushPromises();
    answers[0]!();
    await flushPromises();
    expect(hint()).toMatchObject({ nodes: [2] });
    await move("r2", "r3");
    await move("r3", null);
    answers[2]!();
    await flushPromises();
    expect(hint()).toBeUndefined();
  });

  it("doesn't keep the light of another row when nothing can be said of this one", async () => {
    await move(null, "r1");
    await wait(PASS_MS);
    found = () => Promise.reject(new Error("the tree has been numbered anew"));
    await move("r1", "r2");
    expect(hint()).toBeUndefined();
    // the list has been read again: asked with its new numbers
    found = (p) => ({ ...none, nodes: [...(p.nodes ?? [])], total: 1, seen: 1 });
    await w.setProps({ rows: [row(1), { ...row(2), p: { ...row(2).p, nodes: [42], generation: 2 } }, row(3)] });
    await wait(1);
    expect(hint()).toMatchObject({ nodes: [42] });
    const n = lit.mock.calls.length;
    await w.setProps({ rows: [row(1), { ...row(2), p: { ...row(2).p, nodes: [42], generation: 2 } }, row(3)] }); // the same again
    await wait(1000);
    expect(lit).toHaveBeenCalledTimes(n);
  });

  it("is asked for again in every new picture, a few times a second at most, and stays lit meanwhile", async () => {
    await move(null, "r1");
    await wait(PASS_MS);
    for (let i = 2; i < 32; i++) {
      picture(i);
      set((s) => ({ views: { ...s.views, v1: { ...s.views.v1!, hint: { generation: 1, nodes: [1] } } } })); // (picture() makes the view anew)
      await wait(50);
      expect(hint()).toBeDefined();
    }
    expect(lit.mock.calls.length).toBeGreaterThan(3);
    expect(lit.mock.calls.length).toBeLessThanOrEqual(2 + 1500 / AGAIN_MS);
  });

  it("goes out when the row goes away under the pointer, and when the list does", async () => {
    await move(null, "r2");
    await wait(PASS_MS);
    await w.setProps({ rows: [row(1), row(3)] });
    expect(hint()).toBeUndefined();
    await move(null, "r1");
    await wait(PASS_MS);
    expect(hint()).toBeDefined();
    w.unmount();
    expect(hint()).toBeUndefined();
  });

  it("is lit with the keyboard too, but not by the focus a click leaves behind", async () => {
    let keyboard = true;
    const matches = Element.prototype.matches;
    const seen = vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, q: string) {
      return q === ":focus-visible" ? keyboard : matches.call(this, q);
    });
    at("r1").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await wait(PASS_MS);
    expect(hint()).toMatchObject({ nodes: [1] });
    at("r1").dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: at("r2") }));
    at("r2").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await flushPromises();
    expect(hint()).toMatchObject({ nodes: [2] });
    at("r2").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(hint()).toBeUndefined();
    keyboard = false;
    at("r1").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await wait(1000);
    expect(hint()).toBeUndefined();
    seen.mockRestore();
  });

  it("in a group counts before it, and out of it the group again", async () => {
    await w.setProps({ group: { view: "v1", nodes: [9], generation: 1 } });
    await move(null, "group");
    await move(null, "r1"); // (from the group into it: only an enter)
    await wait(PASS_MS);
    expect(hint()).toMatchObject({ nodes: [1] });
    await move("r1", "group");
    expect(hint()).toMatchObject({ nodes: [9] });
    await move("group", null);
    expect(hint()).toBeUndefined();
  });

  it("does nothing when it stands for nothing, and with the setting off", async () => {
    await w.setProps({ rows: [{ id: "r1", p: null }, row(2)] });
    await move(null, "r1");
    await wait(1000);
    set({ settings: { values: { "appearance.point_lights": false } } as never });
    await move("r1", "r2");
    await wait(1000);
    expect([lit.mock.calls.length, hint()]).toEqual([0, undefined]);
  });

  it("asks for classes by their id, for what is in them and for the rest with a filter", async () => {
    const asks = async (p: object) => {
      lit.mockClear();
      await w.setProps({ rows: [{ id: "r1", p: { view: "v1", ...p } }] });
      await move(null, "r1");
      await wait(PASS_MS);
      await move("r1", null);
      await wait(1000);
      const { view_id, ...q } = lit.mock.calls[0]![0];
      expect(view_id).toBe("v1");
      return Object.fromEntries(Object.entries(q).filter(([k, v]) => v !== null && v !== "" && k !== "syntax"));
    };
    expect(await asks({ cls: "code", nodes: [7], generation: 3 })).toEqual({ class_id: "code", nodes: [7], generation: 3 });
    expect(await asks({ cls: "code/rust" })).toEqual({ filter: ":class:code/rust" });
    expect(await asks({ tag: "red" })).toEqual({ tag: "red" });
    expect(await asks({ special: "free" })).toEqual({ special: "free" });
  });

  it("says why nothing is lit, and what is in a block that isn't it", async () => {
    const answers: [Partial<ViewLit>, string | undefined][] = [
      [{ outside: 1 }, "不在现在放大的这个文件夹里"],
      [{ missing: 1 }, "这幅图里没有"],
      [{ total: 2048 }, "一共 2.0 KB，在图上每一块里都太少，没有标出来"],
      [{ total: 2048, seen: 2048, nodes: [4] }, undefined],
    ];
    for (const [a, says] of answers) {
      found = () => ({ ...none, ...a });
      await move(null, "r1");
      await wait(PASS_MS);
      expect(hint()!.says).toBe(says);
      await move("r1", null);
      await wait(1000);
    }
    found = () => ({ ...none, inside: [{ key: 7, part: 0.3, level: 8, name: "b.txt", size: 2048 }], total: 2048, seen: 2048 });
    await move(null, "r1");
    await wait(PASS_MS);
    expect(hint()!.inside).toEqual([{ node: 7, part: 0.3, label: "b.txt · 2.0 KB（在第 8 层，现在显示 5 层）" }]);
  });
});
