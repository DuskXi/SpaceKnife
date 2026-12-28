// How blocks, bars and sectors show a synced folder, a place not entered and a file only online.

import { themes } from "@design/tokens";
import { describe, expect, it } from "vitest";

import { applyTheme } from "@/lib/theme";
import { paint, Pattern, placeEdge, type PaintOptions, type RGBA, rgba, STRIDE } from "@/treemap/paint";

import { paintFlame } from "./flame/paint";
import { Flag, Kind, Label } from "./frame";
import { paintFrame, SLOT } from "./flamePolar/paint";
import { rowPlace } from "./places";
import { encodeFrame, polarScene, rectScene } from "./testing/fixtures";
import type { PaintSettings, RectFrame } from "./types";

const options: PaintOptions = { dpr: 1, colorMode: "class", classIds: ["video"], hovered: -1, scanning: false, formatSize: String, formatInt: String };
const settings: PaintSettings = {
  colorMode: "class", classIds: ["video"], classColors: [], scanning: false, formatSize: String, formatInt: String, formatDelta: String, haloLevels: Infinity,
  hoverHighlight: true, selectionShadow: true, fontScale: 1, levelContrast: 1, borderContrast: 1, reduced: false, diffTiers: null,
};
const NAMED = Label.NAME | Label.SIZE;

/** A synced folder with a file in it, a mount point of a server, one of some drive, a file only online. */
const frame = () =>
  encodeFrame<RectFrame>(
    "drawlist.v1",
    [
      { key: 1, node: 1, parent: -1, kind: Kind.FOLDER, depth: 1, geo: [0, 0, 300, 200], size: 900n, flags: Flag.SYNCED, label: NAMED, name: "OneDrive" },
      { key: 2, node: 2, parent: 0, kind: Kind.FILE, depth: 2, geo: [2, 20, 296, 178], size: 700n, label: NAMED, name: "a.mp4" },
      { key: 3, node: 3, parent: -1, kind: Kind.COLLAPSED, depth: 1, geo: [300, 0, 100, 100], size: 9n, flags: Flag.NOT_ENTERED | Flag.AWAY, label: NAMED, name: "nas" },
      { key: 4, node: 4, parent: -1, kind: Kind.COLLAPSED, depth: 1, geo: [400, 0, 100, 100], size: 9n, flags: Flag.NOT_ENTERED, label: NAMED, name: "disk2" },
      { key: 5, node: 5, parent: -1, kind: Kind.FILE, depth: 1, geo: [300, 100, 200, 100], size: 9n, flags: Flag.ONLINE, label: NAMED, name: "b.mp4" },
    ],
    { width: 500, height: 200 },
  ).frame;

describe("what a row is", () => {
  it("reads the flags, for files and folders only", () => {
    expect(rowPlace(Kind.FILE, 0)).toBeNull();
    expect(rowPlace(Kind.FILE, Flag.MATCH | Flag.TRASH)).toBeNull();
    expect(rowPlace(Kind.SMALL, Flag.SYNCED)).toBeNull();
    expect(rowPlace(Kind.FOLDER, Flag.SYNCED)).toMatchObject({ tone: "cloud", hollow: false });
    expect(rowPlace(Kind.COLLAPSED, Flag.NOT_ENTERED | Flag.AWAY)).toMatchObject({ tone: "net", hollow: true });
    expect(rowPlace(Kind.COLLAPSED, Flag.NOT_ENTERED)).toMatchObject({ tone: "other", hollow: true });
    expect(rowPlace(Kind.FILE, Flag.ONLINE)).toMatchObject({ tone: "cloud", hollow: true });
    expect(rowPlace(Kind.FILE, Flag.ONLINE | Flag.SYNCED)).toMatchObject({ tone: "cloud", hollow: false }); // partly here
    expect(rowPlace(Kind.FOLDER, Flag.AWAY)).toMatchObject({ tone: "net", hollow: false }); // entered
  });

  it("has a drawable icon for each", () => {
    for (const flags of [Flag.SYNCED, Flag.AWAY, Flag.NOT_ENTERED, Flag.ONLINE]) expect(rowPlace(Kind.COLLAPSED, flags)!.icon.d).toMatch(/^M/);
  });
});

describe("the treemap", () => {
  it("puts the icon in front of the name, which gives it room, and tints the edge", () => {
    for (const theme of ["dark", "light"] as const) {
      applyTheme(theme);
      const P = paint(frame(), options);
      const tone = themes[theme].color.place;
      const [title, file] = P.texts;
      expect(title!.icon?.color).toBe(tone.cloud);
      expect(title!.x).toBe(6 + 15);
      expect(title!.x + title!.icon!.dx).toBe(6);
      expect(file!.icon).toBeUndefined();
      // the frame's own edge, then the header
      expect([...P.instances.subarray(8, 11)]).toEqual([...new Float32Array(rgba(tone.cloud).slice(0, 3))]);
    }
    applyTheme("dark");
  });

  it("draws what is not here hollow, and says why a folder is", () => {
    const f = frame();
    const P = paint(f, options);
    // instances: the synced folder takes two, then one per row
    const at = (row: number) => (row + 1) * STRIDE;
    for (const row of [2, 3, 4]) {
      expect(P.instances[at(row) + 19]).toBe(Pattern.STRIPES_135);
      expect(P.instances[at(row) + 21]).toBe(1); // dashed
    }
    expect(P.instances[at(1) + 19]).toBe(Pattern.NONE);
    const lines = P.texts.map((x) => x.text);
    expect(lines.filter((x) => x === "没有进去扫描")).toHaveLength(2);
    // in a comparison the fill says the change
    const diff = paint(f, { ...options, diff: { tiers: { grow: [1, 2, 3], shrink: [1, 2] } as never, formatDelta: String } });
    expect(diff.instances[at(4) + 19]).toBe(Pattern.NONE);
  });
});

describe("the edge of a solid row", () => {
  it("stands out on every branch hue, in both themes", () => {
    const lum = ([r, g, b]: RGBA) => {
      const f = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (a: RGBA, b: RGBA) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    for (const theme of ["dark", "light"] as const)
      for (const hue of Object.values(themes[theme].visual.branch))
        for (const hex of typeof hue === "string" ? [hue] : Object.values(hue)) {
          for (const tone of ["cloud", "net"] as const) expect(contrast(placeEdge(tone, rgba(hex)), rgba(hex)), `${tone} on ${hex}`).toBeGreaterThan(2);
        }
  });
});

describe("the flame graphs", () => {
  it("show the same with bars and sectors", () => {
    const bars = rectScene({ layout: "flame.v1" }).frame;
    bars.flags[0] = Flag.SYNCED;
    const bar = paintFlame(bars, settings);
    expect(bar.instances[STRIDE + 18]).toBeGreaterThan(0); // the root bar, then row 0: an edge
    expect(bar.texts.some((x) => x.icon)).toBe(true);
    const sectors = polarScene().frame;
    sectors.flags[0] = Flag.SYNCED;
    const s = paintFrame(sectors, settings);
    expect(s.instances[STRIDE + SLOT.shape]).toBeGreaterThan(0);
    expect(s.labels.some((l) => l.icon)).toBe(true);
  });
});
