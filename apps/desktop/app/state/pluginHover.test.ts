// @vitest-environment happy-dom
// What the pointer is on in a plugin's page is lit in the picture (docs/plugins.md, section 5.6):
// only while the pointer is with the plugin, and gone with whatever the user does.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginAskEvent, PluginHover } from "@/protocol/generated";

const { said } = vi.hoisted(() => ({ said: [] as { lit: boolean }[] }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (_: string, p: { hovered: { lit: boolean } }) => void said.push(p.hovered)),
}));
vi.mock("@/state/plugins", () => ({ pluginInSight: (s: { plugin: { hidden: boolean } | null }) => !!s.plugin && !s.plugin.hidden }));

import { endHover, hoverForPlugin, noteForHover, pointerAway } from "./pluginHover";
import { get, resetState, set, type ViewData } from "./store";

const view = { info: { generation: 3 }, frame: { count: 3, cls: [1, 1, 0], kind: [0, 1, 0], rowOf: (k: number) => (k > 90 ? -1 : 0) } } as unknown as ViewData;
const hint = () => get().views.v1!.hint;
const ask = (h: Partial<PluginHover>) => hoverForPlugin({ view: "p", request: 1, hover: { view_id: "v1", generation: 3, nodes: [], inside: [], special: "", finding: false, levels: 5, total: 100, seen: 100, outside: 0, missing: 0, color: "", ...h } } as PluginAskEvent, "A");
async function hover(h: Partial<PluginHover>) {
  let over = false;
  const asked = ask(h).then(() => (over = true));
  await vi.advanceTimersByTimeAsync(0);
  if (!over) await vi.advanceTimersByTimeAsync(40); // it waits for word of the pointer
  await asked;
  vi.advanceTimersByTime(20); // a frame
  return said.at(-1);
}
const user = (type: string) => noteForHover({ type, isTrusted: true } as Event);

let later = 0; // each long after what the one before lit
beforeEach(() => {
  vi.useFakeTimers({ now: Date.now() + (later += 60_000) });
  resetState();
  said.length = 0;
  set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0, title: "x" }], active: "t", views: { v1: view }, plugin: { hidden: false } as never, vocab: { classes: [{ id: "a" }, { id: "video" }] } as never });
  pointerAway();
});
afterEach(() => {
  endHover();
  vi.advanceTimersByTime(5000);
  vi.useRealTimers();
});

describe("what the pointer is on in a plugin", () => {
  it("is lit, and goes out when it leaves", async () => {
    const part = { key: 7, part: 0.3, name: "b.txt", size: 2048, level: 8 };
    expect(await hover({ nodes: [5], inside: [part], color: "#112233", total: 4096, seen: 2048 })).toEqual({ lit: true });
    expect(hint()).toMatchObject({ generation: 3, nodes: [5], color: "#112233", by: "A" });
    expect(hint()).toMatchObject({ inside: [{ node: 7, part: 0.3, label: "b.txt · 2.0 KB（在第 8 层，现在显示 5 层）" }] });
    expect(hint()!.says).toBe("插件「A」指着的一共 4.0 KB，图上亮着其中 50%。条纹铺多少，就占那一块多少");
    expect(await hover({ special: "free" })).toEqual({ lit: true });
    expect(hint()).toMatchObject({ nodes: [], special: "free" });
    // looked for, nowhere, too little: said, nothing lit
    said.length = 0;
    expect(await hover({ finding: true })).toBeUndefined();
    expect(hint()!.says).toContain("正在找");
    for (const [h, says] of [[{ outside: 1 }, "放大的这个文件夹"], [{ missing: 1, total: 0 }, "这次扫描里"], [{ seen: 0, hidden: 100 }, "在隐藏的文件夹里"], [{}, "太少"]] as const) {
      await hover(h);
      expect(hint()!.says).toContain(says);
    }
    // the picture hasn't come up with the tree in time: said as well, and nobody waits for an answer
    said.length = 0;
    expect(await hover({ late: true, generation: 0 })).toBeUndefined();
    expect(hint()).toMatchObject({ nodes: [], inside: [] });
    expect(hint()!.says).toBe("插件「A」指着的，图上一时找不到：图还没跟上刚才的变化，过一会儿再指一次");
    await hover({ late: true, reading: true });
    expect(hint()!.says).toBe("插件「A」指着的，图上一时找不到：SpaceKnife 正在重读磁盘，过一会儿再指一次");
    user("pointermove");
    pointerAway();
    expect(hint()).toBeUndefined();
    // (not while the pointer is in the window's own page)
    user("pointermove");
    await hover({ late: true });
    expect(hint()).toBeUndefined();
    pointerAway();
    await hover({ view_id: "" });
    expect(hint()).toBeUndefined();
    await hover({ nodes: [5] });
    vi.advanceTimersByTime(10_001); // not heard of any more
    expect(hint()).toBeUndefined();
  });

  // the plugin's page lies from (600, 100) to (900, 700); the edge that makes it wider is over its first pixels
  const page = '<div class="treemap"></div><div class="plugin-column"><div class="col-resizer"></div><div class="plugin-place"></div></div>';
  const PICTURE = [300, 400] as const;
  const PLUGIN = [700, 400] as const;
  const move = ([clientX, clientY]: readonly [number, number], more: object = {}) =>
    noteForHover({ type: "pointermove", isTrusted: true, buttons: 0, clientX, clientY, target: document.querySelector(".col-resizer"), ...more } as unknown as Event);
  const setPage = (): void => {
    document.body.innerHTML = page;
    document.querySelector(".plugin-place")!.getBoundingClientRect = () => new DOMRect(600.4, 99.6, 300, 600);
    set({ pluginOnTop: true });
  };
  afterEach(() => void (window.sk = undefined as never));

  it("waits for nothing where the pointer leaves the window's page: there a move onto the plugin's place is one here", async () => {
    setPage();
    window.sk = { platform: "win32" } as never;
    move(PICTURE);
    said.length = 0;
    await ask({ nodes: [5] }); // (no timer runs here)
    expect(said).toEqual([{ lit: false }]);
    move(PLUGIN);
    await ask({ nodes: [5] });
    expect(said).toEqual([{ lit: false }, { lit: false }]);
    pointerAway();
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    endHover();
  });

  it("stays lit while the window hears of every move over the plugin's page (macOS)", async () => {
    setPage();
    window.sk = { platform: "darwin" } as never;
    move(PICTURE);
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    for (let i = 0; i < 5; i++) {
      move(PLUGIN);
      expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    }
    move(PICTURE); // and is theirs again in the picture
    expect(hint()).toBeUndefined();
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
  });

  it("is lit when the pointer came over from the picture without a word (WebKitGTK)", async () => {
    setPage();
    const focus = vi.fn();
    window.sk = { platform: "linux", plugins: { focus } } as never;
    move(PICTURE);
    move(PLUGIN, { isTrusted: false }); // made up by a script
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    move(PICTURE);
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    move(PLUGIN); // the last that the window hears of it
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    // which may also come when it is lit already, or a frame after the page has asked
    move(PLUGIN);
    expect(hint()).toMatchObject({ nodes: [5] });
    move(PICTURE);
    said.length = 0;
    const late = ask({ nodes: [6] });
    await vi.advanceTimersByTimeAsync(18);
    move(PLUGIN);
    await vi.advanceTimersByTimeAsync(40);
    await late;
    expect([said, hint()]).toMatchObject([[{ lit: true }], { nodes: [6] }]);
    // it asks for another meanwhile: that one is lit
    move(PICTURE);
    said.length = 0;
    const both = [ask({ nodes: [7] }), ask({ nodes: [8] })];
    move(PLUGIN);
    await vi.advanceTimersByTimeAsync(60);
    await Promise.all(both);
    expect([said, hint()]).toMatchObject([[{ lit: false }, { lit: true }], { nodes: [8] }]);
    move([700, 80]);
    expect(hint()).toBeUndefined();
    // and back to the picture it goes out, however often
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(2000);
      move(PLUGIN);
      expect((await hover({ nodes: [5] }))!.lit).toBe(true);
      move(PICTURE);
      expect(hint()).toBeUndefined();
    }
    // covered, or put away: that place is the window's own
    set({ pluginOnTop: false });
    move(PLUGIN);
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    expect(focus).not.toHaveBeenCalled(); // where the keyboard is has nothing to do with it
  });

  it("says no after the same time whatever it is for, also to one that something came after (WebKitGTK)", async () => {
    const reasons: Record<string, () => unknown> = {
      "the pointer is here": () => move(PICTURE),
      "and has clicked": () => (move(PICTURE), user("pointerdown"), move(PICTURE)),
      "and turned the wheel": () => (move(PICTURE), user("wheel")),
      "a key, the pointer on the plugin": () => (move(PLUGIN), user("keydown")),
      "something is open over it": () => (move(PLUGIN), set({ paletteOpen: true })),
      "another picture": () => (move(PLUGIN), set({ plugin: { hidden: true } as never })),
    };
    for (const [why, first] of Object.entries(reasons)) {
      for (const after of [[], [{ view_id: "" }], [{ finding: true }]] as Partial<PluginHover>[][]) {
        pointerAway();
        set({ paletteOpen: false, plugin: { hidden: false } as never });
        setPage();
        window.sk = { platform: "linux" } as never;
        first();
        said.length = 0;
        const all = [ask({ nodes: [5] })];
        await vi.advanceTimersByTimeAsync(25);
        all.push(...after.map(ask));
        await vi.advanceTimersByTimeAsync(14);
        expect([why, after, said]).toEqual([why, after, []]);
        await vi.advanceTimersByTimeAsync(1);
        expect([why, after, said]).toEqual([why, after, [{ lit: false }]]);
        await vi.advanceTimersByTimeAsync(40);
        await Promise.all(all);
        expect(said.length).toBe(1);
      }
    }
    set({ paletteOpen: false, plugin: { hidden: false } as never });
    // clicked in the picture and then over to the plugin: the first that it points at is lit
    move(PICTURE);
    user("pointerdown");
    const late = ask({ nodes: [5] });
    await vi.advanceTimersByTimeAsync(18);
    move(PLUGIN);
    await vi.advanceTimersByTimeAsync(40);
    await late;
    expect(said.at(-1)).toEqual({ lit: true });
  });

  it("takes the pointer for the plugin's from the page's first pixel to its last, and not while something is dragged (WebKitGTK)", async () => {
    setPage();
    window.sk = { platform: "linux" } as never;
    const over = async (at: readonly [number, number], more: object = {}) => {
      vi.advanceTimersByTime(2000);
      move(PICTURE);
      move(at, more);
      return (await hover({ nodes: [5] }))!.lit;
    };
    for (const at of [[600, 400], [899, 400], [700, 100], [700, 699]] as const) expect([at, await over(at)]).toEqual([at, true]);
    for (const at of [[599, 400], [900, 400], [700, 99], [700, 700]] as const) expect([at, await over(at)]).toEqual([at, false]);
    // the edge is held, and is as narrow as it goes: the pointer is in there, and still the window's
    expect(await over(PLUGIN, { buttons: 1 })).toBe(false);
    move(PLUGIN, { type: "pointerup" });
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    move(PLUGIN, { type: "pointerdown", buttons: 1 });
    expect(hint()).toBeUndefined();
  });

  it("is not lit while the pointer is in the window, and ends with what the user does there", async () => {
    await hover({ nodes: [5] });
    user("pointermove");
    expect(hint()).toBeUndefined();
    expect(await hover({ nodes: [5] })).toEqual({ lit: false });
    pointerAway();
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    // a key: the pointer still rests on the plugin, and it must not come back at once
    user("keydown");
    expect(hint()).toBeUndefined();
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    window.dispatchEvent(new Event("blur")); // the keyboard is with the plugin again
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
  });

  it("is of the picture on the screen, or nothing", async () => {
    expect((await hover({ nodes: [5], view_id: "v2" }))!.lit).toBe(false);
    // of the numbering before (a file changed meanwhile): the picture knows what to make of it
    expect((await hover({ nodes: [5], generation: 2 }))!.lit).toBe(true);
    expect(hint()).toMatchObject({ generation: 2, nodes: [5] });
    set({ plugin: { hidden: true } as never });
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    set({ plugin: { hidden: false } as never });
    await hover({ nodes: [5] });
    set({ plugin: null });
    expect(hint()).toBeUndefined();
  });

  it("is lit anew in a new picture by the program itself, and for no longer than the page meant it", async () => {
    await hover({ nodes: [5] });
    vi.advanceTimersByTime(9000);
    set({ views: { v1: { ...get().views.v1!, info: { generation: 4 } } as unknown as ViewData } });
    expect((await hover({ nodes: [6], generation: 4, again: true }))!.lit).toBe(true);
    expect(hint()).toMatchObject({ generation: 4, nodes: [6] });
    vi.advanceTimersByTime(1100);
    expect(hint()).toBeUndefined();
    // it has gone out: a new picture is no reason to light it
    expect((await hover({ nodes: [6], generation: 4, again: true }))!.lit).toBe(false);
    expect(hint()).toBeUndefined();
  });

  it("isn't taken back while the same is looked for again in the tree numbered anew", async () => {
    await hover({ nodes: [5] });
    const was = hint();
    set({ views: { v1: { ...get().views.v1!, info: { generation: 4 } } as unknown as ViewData } });
    await hover({ finding: true, generation: 4 });
    expect(hint()).toBe(was);
    await hover({ nodes: [6], generation: 4 });
    expect(hint()).toMatchObject({ nodes: [6] });
    // so with new numbers for some of it only (a folder read again)
    await hover({ nodes: [95], generation: 4 });
    const some = hint();
    await hover({ finding: true, generation: 4 });
    expect(hint()).toBe(some);
    await hover({ nodes: [6], generation: 4 });
    // something else is pointed at: that is looked for
    await hover({ finding: true, generation: 4 });
    expect(hint()!.says).toContain("正在找");
  });

  it("is drawn once for the same, and only the last of what comes within a frame", async () => {
    await hover({ nodes: [5] });
    const was = hint();
    await hover({ nodes: [5] });
    expect(hint()).toBe(was);
    const send = (n: number) => hoverForPlugin({ view: "p", request: 1, hover: { view_id: "v1", generation: 3, nodes: [n], inside: [], special: "", finding: false, levels: 5, total: 1, seen: 1, outside: 0, missing: 0, color: "" } } as unknown as PluginAskEvent, "A");
    await Promise.all([send(1), send(2), send(3)]);
    expect(hint()).toBe(was);
    vi.advanceTimersByTime(20);
    expect(hint()).toMatchObject({ nodes: [3] });
  });

  it("goes down a list, and does not flicker", async () => {
    for (let n = 1; n <= 8; n++) {
      await hover({ nodes: [n] });
      vi.advanceTimersByTime(80);
      expect(hint()).toMatchObject({ nodes: [n] });
    }
    vi.advanceTimersByTime(2000);
    const seen: unknown[] = [];
    for (let i = 0; i < 20; i++) {
      await hover({ nodes: [100 + (i % 2)] });
      seen.push((hint() as unknown as { nodes: number[] }).nodes[0]);
      vi.advanceTimersByTime(100);
    }
    const changes = seen.filter((x, i) => i && x !== seen[i - 1]).length;
    expect(changes).toBeLessThanOrEqual(12); // of 19: three times each way, then it stands still for a second
    expect(new Set(seen.slice(7, 14)).size).toBe(1);
  });

  it("does not let one block go on and out again and again, whatever is lit beside it, or nothing between", async () => {
    const lit = (k: number) => !!hint() && (hint() as unknown as { nodes: number[] }).nodes.includes(k);
    const flips = async (k: number, what: (i: number) => Promise<unknown>) => {
      vi.advanceTimersByTime(5000);
      const seen: boolean[] = [];
      for (let i = 0; i < 20; i++) {
        await what(i);
        seen.push(lit(k));
        vi.advanceTimersByTime(80);
      }
      const n = seen.slice(0, 11).filter((x, i, all) => i > 0 && x !== all[i - 1]).length;
      expect(seen.slice(6, 14).join(), `${k}: ${seen.join()}`).toBe(Array(8).fill(true).join()); // it stands still, lit
      return n;
    };
    expect(await flips(5, (i) => hover({ nodes: i % 2 ? [500 + i] : [5, 500 + i] }))).toBeLessThanOrEqual(6);
    const none = () => hoverForPlugin({ view: "p", request: 1, hover: { view_id: "" } } as unknown as PluginAskEvent, "A").then(() => vi.advanceTimersByTime(20));
    expect(await flips(6, (i) => (i % 2 ? none() : hover({ nodes: [6] })))).toBeLessThanOrEqual(6);
    // what the page said last holds in the end
    await none();
    vi.advanceTimersByTime(1100);
    expect(hint()).toBeUndefined();
  });
});
