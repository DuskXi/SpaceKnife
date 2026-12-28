// @vitest-environment happy-dom
// What shows the row under the pointer: the same boxes and colours as painted into the picture, but
// small things over it, of which only what changes is touched.

import { describe, expect, it, vi } from "vitest";

import { themes, tokens } from "@design/tokens";

import { cssOf, type HoverLook, HoverView, SvgPath } from "./hoverLook";
import { flameHover } from "./flame/hover";
import { paintFlameOverlay } from "./flame/paint";
import { polarHover } from "./flamePolar/hover";
import { paintOverlay } from "./flamePolar/paint";
import { Flag, Kind } from "./frame";
import { encodeFrame, polarScene, rectScene } from "./testing/fixtures";
import { treemapHover } from "./treemap/hover";
import { type PaintOptions, rgba, STRIDE } from "@/treemap/paint";
import { HIT_NONE, HIT_ROOT, type PaintSettings, type RectFrame } from "./types";

const S: PaintSettings = { colorMode: "class", classIds: ["other", "video", "doc", "archive"], classColors: [], scanning: false, formatSize: (b) => `${b} B`, formatInt: String, formatDelta: String, haloLevels: Infinity, hoverHighlight: true, selectionShadow: true, fontScale: 1, levelContrast: 1, borderContrast: 1, reduced: false, diffTiers: null };
const O: PaintOptions = { ...S, dpr: 1, hovered: -1 };
const T = tokens.treemap;

describe("a hovered row", () => {
  it("in the flame graph is shown by the boxes the picture had for it", () => {
    for (const info of [{}, { selected_row: null }])
      for (const haloLevels of [0, 1, Infinity]) {
        const f = rectScene({ layout: "flame.v1", info }).frame;
        const s = { ...S, haloLevels, selectionShadow: false };
        for (const hit of [HIT_NONE, HIT_ROOT, ...f.key.keys()]) {
          const p = paintFlameOverlay(f, s, hit);
          const boxes = Array.from({ length: p.count }, (_, i) => [...p.instances.subarray(i * STRIDE, i * STRIDE + 4)]);
          const rings = f.info.selected_row === null ? 0 : 2;
          expect(flameHover(f, s, hit).under.map(({ box: b }) => [b.x, b.y, b.w, b.h]), `row ${hit}, ${haloLevels} levels`).toEqual(boxes.slice(0, p.count - rings));
        }
      }
  });

  it("in the polar one lights as many sectors, and is named in the disc", () => {
    const scene = polarScene().frame;
    const f = { ...scene, flags: scene.flags.map(() => 0) }; // nothing selected
    const none = { rows: new Set<number>(), disc: false };
    for (const hit of [HIT_ROOT, ...f.key.keys()]) {
      const look = polarHover(f, S, hit, none, []);
      expect(look.under.length, `row ${hit}`).toBe(paintOverlay(f, { ...S, haloLevels: Infinity }, hit, -1).count);
      expect(look.under.every((s) => /^M.*Z$/.test(s.path!))).toBe(true);
      expect(look.over.map((p) => p.key)).toEqual(hit === HIT_ROOT ? [] : [`centre ${hit}`]);
    }
    // what the selection lights already isn't lit twice
    const deep = f.rowOf(6);
    expect(polarHover(f, S, deep, { rows: new Set([f.parent[deep]!]), disc: true }, []).under.map((s) => s.key)).not.toContain(`sector ${f.parent[deep]}`);
    expect(polarHover(f, S, HIT_NONE, none, [])).toEqual({ under: [], over: [] });
  });

  it("keeps the light and the name of a known place on its lit header", () => {
    const f = rectScene().frame;
    const texts: string[] = [];
    let rows = 0;
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k) => t[k as string] ?? (k === "measureText" ? () => ({ width: 10 }) : k === "createLinearGradient" ? () => ({ addColorStop: () => undefined }) : k === "fillText" ? (s: string) => texts.push(s) : k === "fillRect" ? () => rows++ : () => undefined),
      set: (t, k, v) => ((t[k as string] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    const child = [...f.parent].findIndex((p) => p === 0);
    const drawn = (known: RectFrame["known"]) => {
      texts.length = rows = 0;
      treemapHover({ ...f, known, flags: f.flags.map(() => 0) }, O, child).over.find((p) => p.key === "header 0")!.paint(ctx);
      return { rows, named: texts.includes("Git repository") };
    };
    expect(drawn(null)).toEqual({ rows: 0, named: false });
    const lit = drawn(new Map([[0, { name: "Git repository", part: "whole", power: 1 }]]));
    expect(lit.rows).toBeGreaterThan(5);
    expect(lit.named).toBe(true);
    // one that is a further folder of the place: the line alone, no name
    const link = drawn(new Map([[0, { name: "Git repository", part: "link", power: 0.45 }]]));
    expect(link.rows).toBeLessThanOrEqual(2);
    expect(link.named).toBe(false);
  });

  it("in the treemap has the line, and its folders' headers lit but those the selection lights", () => {
    const row = (key: number, parent: number, kind: number, geo: [number, number, number, number], flags = 0) => ({ key, node: key, parent, kind, depth: parent < 0 ? 1 : 2, geo, size: 1n, name: `n${key}`, flags });
    const f = encodeFrame<RectFrame>("drawlist.v1", [row(1, -1, Kind.FOLDER, [0, 0, 300, 200], Flag.ON_PATH), row(2, 0, Kind.FOLDER, [3, 22, 150, 170]), row(3, 1, Kind.FILE, [6, 40, 100, 100]), row(4, 0, Kind.FILE, [160, 22, 50, 50], Flag.SELECTED)], { width: 400, height: 300 }).frame;
    const look = treemapHover(f, O, 2);
    expect(look.under).toEqual([{ key: "line", box: { x: 6, y: 40, w: 100, h: 100 }, radius: T.geometry.fileRadius, line: { color: themes.dark.treemap.state.hoverInset, width: 1 } }]);
    expect(look.over.map((p) => [p.key, p.box])).toEqual([["header 1", { x: 4, y: 23, w: 148, h: 17 }]]);
    expect(treemapHover(f, { ...O, haloLevels: 0 }, 2).over).toEqual([]);
    expect(treemapHover(f, { ...O, hoverHighlight: false }, 2).under).toEqual([]);
    expect(treemapHover(f, O, HIT_NONE)).toEqual({ under: [], over: [] });
    // (down to the first block in it: that one lies over the header's last pixel)
    // drawn as a header is, in the colours of a lit one
    const said: string[] = [];
    const fills: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : k === "measureText" ? (x: string) => ({ width: x.length * 6 }) : (x: unknown) => void (k === "fillText" ? said.push(String(x)) : k === "fill" ? fills.push(String(t.fillStyle)) : 0)),
      set: (t, k: string, v) => ((t[k] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    look.over[0]!.paint(ctx);
    expect(said).toEqual(["n2", "1 B"]);
    expect(fills.at(-1)).toBe(cssOf(rgba(T.halo.bg)));
  });
});

describe("the elements", () => {
  const box = { x: 10, y: 20, w: 30, h: 40 };
  const paint = vi.fn();
  const look = (under: HoverLook["under"], over: string[] = []): HoverLook => ({ under, over: over.map((key) => ({ key, box, paint })) });
  const setup = () => {
    const [under, over] = [document.createElement("div"), document.createElement("div")];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ setTransform: vi.fn() } as never);
    paint.mockClear();
    return { under, over, v: new HoverView(under, over) };
  };

  it("change where something changes: from block to block in a folder that is the line alone", () => {
    const { under, over, v } = setup();
    const bar = { key: "bar 1", box, fill: "rgb(1 2 3 / 0.5)" };
    v.show(look([bar, { key: "line", box, line: { color: "#fff", width: 2 } }], ["header 1"]), 2);
    const [a, line] = [...under.children] as HTMLElement[];
    // four edges between the corners, each moved to its place: 30 × 40 px at (10, 20), 2 px wide
    const at = (el: Element) => [...el.children].slice(0, 4).map((x) => [(x as HTMLElement).style.transform, (x as HTMLElement).style.width, (x as HTMLElement).style.height]);
    expect(at(line!)).toEqual([["translate(6px, 10px)", "13px", "1px"], ["translate(19px, 11px)", "1px", "18px"], ["translate(6px, 29px)", "13px", "1px"], ["translate(5px, 11px)", "1px", "18px"]]);
    const seen = vi.fn();
    new MutationObserver(seen).observe(under, { subtree: true, childList: true, attributes: true });
    const header = over.children[0];
    v.show(look([bar, { key: "line", box: { ...box, x: 60 }, line: { color: "#fff", width: 2 } }], ["header 1"]), 2);
    expect([...under.children]).toEqual([a, line]);
    expect(at(line!)[3]![0]).toBe("translate(30px, 11px)");
    expect(over.children[0]).toBe(header);
    expect(paint).toHaveBeenCalledTimes(1);
  });

  it("go when they aren't in it any more, their canvases used again; all of them with the picture", () => {
    const { under, over, v } = setup();
    v.show(look([{ key: "line", box }], ["header 1", "header 2"]), 1);
    const [first, second] = [...over.children];
    v.show(look([], ["header 2", "header 3"]), 1);
    expect(under.children).toHaveLength(0);
    expect([...over.children]).toEqual([second, first]);
    expect(paint).toHaveBeenCalledTimes(3);
    v.clear();
    expect(over.children).toHaveLength(0);
    expect((first as HTMLCanvasElement).width).toBe(0);
    v.show(look([], ["header 2"]), 1); // of another picture: drawn anew
    expect(paint).toHaveBeenCalledTimes(4);
  });

  it("follow an arc of any length", () => {
    const p = new SvgPath();
    p.arc(0, 0, 10, 0, 2 * Math.PI);
    p.closePath();
    expect(String(p)).toBe("M10 0A10 10 0 0 1 -10 0A10 10 0 0 1 10 0Z");
    const q = new SvgPath();
    q.moveTo(5, 0);
    q.arc(0, 0, 10, 0, Math.PI, true);
    expect(String(q)).toBe("M5 0L10 0A10 10 0 0 0 0 -10A10 10 0 0 0 -10 0");
  });
});
