// The marks' colour on the blocks keeps their labels readable, in both themes and with any accent,
// and can be told from the blocks without it; the pictures of the marks are made once per change and
// let go when nothing is to be seen (markPaint.ts).

import { afterEach, describe, expect, it } from "vitest";

import { themes } from "@design/tokens";

import { diffTiers } from "@/lib/diff";
import { applyAccent, applyTheme, onAccentHex, accentHex, palette } from "@/lib/theme";
import { labelColors, type RGBA, rgba } from "@/treemap/paint";

import { center } from "./colors";
import { Kind } from "./frame";
import { flameGeometry } from "./flame/geometry";
import { insideSet } from "./inside";
import { BAND, bandColor, bandOn, blend, contrastOn, COVER, coverOf, MarkLayers, ON_BANDS, paintOver, paintUnder, READABLE, REST, type Skin, skinOf, tintsOf } from "./markPaint";
import { HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, markSet } from "./marks";
import { fromLch, toLch } from "./oklch";
import { encodeFrame, PathRecorder, rectScene } from "./testing/fixtures";
import { treemapGeometry } from "./treemap/geometry";
import { HIT_ROOT, type PaintSettings, type RectFrame } from "./types";

const THEMES = ["dark", "light"] as const;
// the presets, and colours a user may choose
const ACCENTS = ["#8B9CFF", "#D4FF3A", "#5EC8B8", "#F2A65A", "#FF2020", "#FFE600", "#101010", "#FFFFFF"];
afterEach(() => (applyTheme("dark"), applyAccent("#8B9CFF")));

/** Every hex colour below a token group. */
const all = (o: object): [string, string][] => Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? (v.startsWith("#") && v.length === 7 ? [[k, v] as [string, string]] : []) : v && typeof v === "object" ? all(v).map(([n, c]) => [`${k}.${n}`, c] as [string, string]) : []));

/** What a row can be painted with: classes, ages, changes, branches, rings, headers, stripes. */
function skins(): [string, Skin][] {
  const P = palette();
  const T = P.treemap;
  const fills = [...all(T.class), ...all(T.time), ...all(T.diff), ...all(P.visual.branch), ...all(P.visual.ring), ["collapsed", T.collapsed] as [string, string]];
  const out: [string, Skin][] = fills.map(([n, c]) => {
    const bg = rgba(c);
    const [ink, sub] = labelColors(bg);
    return [`${n} ${c}`, { bg, ink, sub }];
  });
  for (const [n, l] of Object.entries(T.level)) out.push([`header ${n}`, { bg: rgba(l.headerBg), ink: l.headerText, sub: l.headerSub }]);
  for (const n of ["free", "unknown", "pending"] as const) for (const s of ["stripeA", "stripeB"] as const) out.push([`${n} ${s}`, { bg: rgba(T[n][s]), ink: T[n].text, sub: T[n].sub }]);
  out.push(["centre", { bg: center().bg, ink: center().text, sub: center().sub }]);
  return out;
}
const lab = (c: RGBA) => {
  const [L, C, h] = toLch(c);
  return [L, C * Math.cos(h), C * Math.sin(h)] as const;
};
const away = (a: RGBA, b: RGBA) => Math.hypot(...lab(a).map((x, i) => x - lab(b)[i]!));
const skin = (hex: string): Skin => {
  const [ink, sub] = labelColors(rgba(hex));
  return { bg: rgba(hex), ink, sub };
};

describe("the cover of a block", () => {
  it.each(THEMES)("leaves every name and size as readable as before, or 6.5 and 5 to 1 (%s)", (theme) => {
    applyTheme(theme);
    expect(skins().length).toBeGreaterThan(60);
    for (const accent of [themes[theme].color.accent.default, ...ACCENTS])
      for (const [name, s] of skins()) {
        const { over, both } = coverOf(s, accent);
        for (const k of ["ink", "sub"] as const) expect(contrastOn(s[k], both), `${name}, ${k} under ${accent}`).toBeGreaterThanOrEqual(Math.min(READABLE[k], contrastOn(s[k], s.bg)) - 1e-4);
        expect(over.every((x) => x >= 0 && x <= 1)).toBe(true);
      }
  });

  it.each(THEMES)("leaves a class its colour: the nearest is still its own, the hue the same (%s)", (theme) => {
    applyTheme(theme);
    const classes = all(palette().treemap.class);
    expect(classes).toHaveLength(10);
    for (const accent of [accentHex(), "#D4FF3A", "#F2A65A"])
      for (const [name, hex] of classes) {
        const { both } = coverOf(skin(hex), accent);
        // (「其他」 is grey: it takes a little of the accent)
        if (toLch(rgba(hex))[1] < 0.045) continue;
        const nearest = classes.map(([n, c]) => [n, away(rgba(c), both)] as const).sort((a, b) => a[1] - b[1])[0]![0];
        expect(nearest, `${name} under ${accent}`).toBe(name);
        const turn = Math.abs(toLch(both)[2] - toLch(rgba(hex))[2]);
        expect(Math.min(turn, 2 * Math.PI - turn), name).toBeLessThan((3 * Math.PI) / 180);
      }
  });

  it.each(THEMES)("gives a grey block, a folder, the accent's hue (%s)", (theme) => {
    applyTheme(theme);
    const T = palette().treemap;
    for (const bg of [T.collapsed, T.class.other, T.level[1].headerBg]) {
      const { both } = coverOf(theme === "dark" ? { bg: rgba(bg), ink: "#FFFFFF", sub: "#FFFFFFDB" } : { bg: rgba(bg), ink: "#0A0B0D", sub: "#0A0B0DD6" }, accentHex());
      expect(toLch(both)[1], bg).toBeGreaterThan(toLch(rgba(bg))[1] * 1.15);
      const turn = Math.abs(toLch(both)[2] - toLch(rgba(accentHex()))[2]);
      expect(Math.min(turn, 2 * Math.PI - turn), bg).toBeLessThan(0.35);
    }
  });
});

describe("the bands of the light marks", () => {
  it.each(THEMES)("leave the labels readable, whatever colour is asked for (%s)", (theme) => {
    applyTheme(theme);
    const colors = [accentHex(), ...ACCENTS, "#000000", ...all(palette().treemap.class).map(([, c]) => c)];
    for (const color of colors)
      for (const [name, s] of skins()) {
        const { both } = coverOf(s, accentHex());
        const on = blend(bandOn(s, both, color), BAND, both);
        for (const k of ["ink", "sub"] as const) expect(contrastOn(s[k], on), `${name}, ${k} on ${color}`).toBeGreaterThanOrEqual(Math.min(ON_BANDS[k], contrastOn(s[k], both)) - 1e-4);
      }
  });

  it.each(THEMES)("can be seen on every class and on folders, also in the colour of the class itself (%s)", (theme) => {
    applyTheme(theme);
    const T = palette().treemap;
    for (const [name, hex] of [...all(T.class), ["folder", T.collapsed] as [string, string]])
      for (const color of [accentHex(), hex]) {
        const s = skin(hex);
        const { both } = coverOf(s, accentHex());
        const on = blend(bandOn(s, both, color), BAND, both);
        expect(Math.hypot(on[0] - both[0], on[1] - both[1], on[2] - both[2]), `${name} in ${color}`).toBeGreaterThan(0.06);
      }
  });

  it.each(THEMES)("stand out from the rest of a block that only partly is it, and its name can be read there (%s)", (theme) => {
    applyTheme(theme);
    // (nothing is known to be in free or unknown space, or in what waits for the scan)
    for (const [name, s] of skins().filter(([n]) => !/^(free|unknown|pending)/.test(n))) {
      const { over, both } = coverOf(s, accentHex());
      const rest = blend(over, REST, s.bg);
      for (const k of ["ink", "sub"] as const) expect(contrastOn(s[k], rest), `${name}, ${k}`).toBeGreaterThanOrEqual(Math.min(READABLE[k], contrastOn(s[k], s.bg)) - 0.6);
      const band = blend(bandOn(s, both, accentHex()), BAND, both);
      // the band or what is between two of them
      const far = (c: RGBA) => Math.hypot(...[0, 1, 2].map((i) => c[i]! - rest[i]!));
      expect(Math.max(far(band), far(both)), name).toBeGreaterThan(0.06);
    }
    // the words in a block, on their own ground
    expect(contrastOn(palette().color.text.primary, rgba(palette().color.bg.raised))).toBeGreaterThanOrEqual(READABLE.ink);
  });

  it("take a colour as six digits only, else the accent", () => {
    expect(bandColor("#1FAE8a")).toBe("#1FAE8a");
    for (const bad of [undefined, "", "red", "#fff", "#12345678", "url(x)", "#1FAE8A;"]) expect(bandColor(bad)).toBe(accentHex());
  });
});

describe("the marks", () => {
  it.each(THEMES)("has a line around it that stands out from the picture's ground, with a thin one of the opposite shade (%s)", (theme) => {
    applyTheme(theme);
    expect(contrastOn(accentHex(), rgba(palette().treemap.ground))).toBeGreaterThanOrEqual(3);
    expect(contrastOn(onAccentHex(), rgba(accentHex()))).toBeGreaterThanOrEqual(4.5);
  });

  it("is worked out from what the row is really painted with", () => {
    const rows = [Kind.FOLDER, Kind.FILE, Kind.FREE, Kind.PENDING, Kind.SMALL].map((kind, i) => ({ key: i + 1, node: i + 1, parent: -1, kind, depth: 1, geo: [i * 60, 0, 50, 50] as const, cls: 0, size: 1n, delta: 5n << 30n }));
    const f = encodeFrame<RectFrame>("drawlist.v1", rows, { width: 400, height: 60 }).frame;
    const s = { colorMode: "class", classIds: ["video"], classColors: ["#112233"], diffTiers: null } as unknown as PaintSettings;
    const T = palette().treemap;
    expect(skinOf(f, 0, s)).toMatchObject({ bg: rgba(T.level[0].headerBg), ink: T.level[0].headerText });
    expect(skinOf(f, 1, s).bg).toEqual(rgba("#112233")); // the user's colour for the class
    expect(skinOf(f, 2, s)).toMatchObject({ bg: rgba(T.free.stripeA), ink: T.free.text });
    expect(skinOf(f, 3, s).bg).toEqual(rgba(T.pending.stripeA));
    expect(skinOf(f, HIT_ROOT, s).bg).toEqual(center().bg);
    const diff = { ...s, diffTiers: diffTiers(8 * 2 ** 30).tiers } as PaintSettings;
    expect(skinOf(f, 1, diff).bg).not.toEqual(rgba("#112233"));
    expect(tintsOf(f, s)(1)).toEqual({ over: expect.stringMatching(/^rgb\(/), both: expect.stringMatching(/^rgb\(/), band: undefined });
    expect(tintsOf(f, s, "#1FAE8A")(1).band).toMatch(/^rgb\(/);
  });

  it("change lightness and chroma, not hue", () => {
    for (const hex of ["#E07A1F", "#1FAE8A", "#2B2F38", "#FFFFFF", "#000000"]) {
      const back = fromLch(toLch(rgba(hex)));
      for (let i = 0; i < 3; i++) expect(back[i]!).toBeCloseTo(rgba(hex)[i]!, 2);
    }
    // more than the screen has: less chroma, the hue stays
    const [, , h] = toLch(fromLch([0.7, 0.4, 0.9]));
    expect(h).toBeCloseTo(0.9, 1);
  });
});

// ------------------------------------------------------------------ the pictures

type Call = { op: string; alpha: number; mode: string; fill: string; width: number; path?: unknown };
/** A canvas that keeps what is done to it. */
function sheet() {
  const calls: Call[] = [];
  const state = { globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "", strokeStyle: "", lineWidth: 1, shadowBlur: 0 };
  const saved: (typeof state)[] = [];
  const canvas = { width: 0, height: 0 } as HTMLCanvasElement & { ctx: CanvasRenderingContext2D; calls: Call[] };
  const ctx = new Proxy(state as Record<string, unknown>, {
    get(t, k: string) {
      if (k in state) return t[k];
      if (k === "canvas") return canvas;
      if (k === "createPattern") return () => ({ setTransform() {} });
      if (k === "save") return () => void saved.push({ ...state });
      if (k === "restore") return () => void Object.assign(state, saved.pop());
      return (path: unknown) => void calls.push({ op: k, alpha: state.globalAlpha, mode: state.globalCompositeOperation, fill: String(k === "stroke" ? state.strokeStyle : state.fillStyle), width: state.lineWidth, path });
    },
    set: (t, k: string, v) => ((t[k] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  Object.assign(canvas, { getContext: () => ctx, ctx, calls });
  return canvas;
}
const recorder = () => new PathRecorder() as unknown as Path2D;
const settings = { colorMode: "class", classIds: [], classColors: [], diffTiers: null } as unknown as PaintSettings;
const pick = (rows: number[], light: boolean) => {
  const f = rectScene({ layout: "flame.v1" }).frame;
  return markSet(flameGeometry, f, { rows, light }, 1, tintsOf(f, settings), recorder);
};

describe("the pictures of the marks", () => {
  it("veil everything once per weight and take what is lit out of both", () => {
    const [c, work] = [sheet(), sheet()];
    const [full, light] = [pick([1], false), pick([0], true)];
    paintOver(c.ctx, work.ctx, full, light, 400, 200);
    expect(c.calls.filter((x) => x.op === "fillRect").map((x) => x.fill)).toEqual([palette().treemap.pointed.veil, palette().treemap.pointed.veilLight]);
    const out = c.calls.filter((x) => x.mode === "destination-out" && x.op === "fill");
    expect(out.map((x) => x.path)).toEqual([full.area, light.area]);
    expect(out.every((x) => x.fill === "#000000")).toBe(true); // all of it, not as much as the veil is opaque
    expect(c.calls.filter((x) => x.op === "drawImage")).toHaveLength(2); // one outline each, made aside
  });

  it("take only part of the veil off a block that something is in, and all of it off that part", () => {
    const f = rectScene({ layout: "flame.v1" }).frame;
    const inside = insideSet(flameGeometry, f, [{ node: f.key[0]!, part: 0.3, label: "" }], new Set(), 1, tintsOf(f, settings, "#1FAE8A"), () => 10, recorder)!;
    const light = { ...pick([], true), inside };
    const [c, work, under, tile] = [sheet(), sheet(), sheet(), sheet()];
    paintOver(c.ctx, work.ctx, null, light, 400, 200);
    const out = c.calls.filter((x) => x.mode === "destination-out" && x.op === "fill");
    expect(out.map((x) => [x.path, x.alpha])).toEqual([[light.area, 1], [inside.area, 0.55], [inside.strips, 1]]);
    expect(c.calls.some((x) => x.op === "stroke" && x.path === inside.frame && x.fill === accentHex())).toBe(true);
    paintUnder(under.ctx, work.ctx, tile.ctx, [light], 400, 200);
    const laid = under.calls.filter((x) => x.op === "drawImage").map((x) => x.alpha);
    expect(laid).toEqual([COVER, 0.86, REST, COVER, BAND]);
  });

  it("lay the colour on in one go, folders under their files", () => {
    const f = encodeFrame<RectFrame>("drawlist.v1", [{ key: 1, node: 1, parent: -1, kind: Kind.FOLDER, depth: 1, geo: [0, 0, 100, 100], size: 2n }, { key: 2, node: 2, parent: 0, kind: Kind.FILE, depth: 2, geo: [2, 20, 90, 70], size: 1n }], { width: 400, height: 200 }).frame;
    const s = markSet(treemapGeometry, f, { rows: [0], light: true }, 1, tintsOf(f, settings), recorder);
    const [c, work, tile] = [sheet(), sheet(), sheet()];
    paintUnder(c.ctx, work.ctx, tile.ctx, [s], 400, 200);
    const laid = c.calls.filter((x) => x.op === "drawImage");
    expect(laid).toHaveLength(2); // the cover, the seams; no bands were asked for
    expect(laid[0]!.alpha).toBe(COVER);
    const fills = work.calls.filter((x) => x.op === "fill" && x.mode === "source-over").slice(0, 2);
    expect(fills.map((x) => [x.path, x.alpha])).toEqual(s.tints.map((t) => [t.path, 1]));
  });

  it("run the bands through all of a piece at once", () => {
    const f = rectScene({ layout: "flame.v1" }).frame;
    const s = markSet(flameGeometry, f, { rows: [0, 1], light: true }, 1, tintsOf(f, settings, "#1FAE8A"), recorder);
    const [c, work, tile] = [sheet(), sheet(), sheet()];
    paintUnder(c.ctx, work.ctx, tile.ctx, [s], 400, 200);
    expect(c.calls.filter((x) => x.op === "drawImage").map((x) => x.alpha)).toEqual([COVER, expect.any(Number), BAND]);
    // one rectangle keeps the bands of everything that was filled, whatever its colour
    expect(work.calls.filter((x) => x.mode === "destination-in").map((x) => x.op)).toEqual(["fillRect"]);
    expect([tile.width, tile.height]).toEqual([8, 24]);
  });

  it("are made once, faded by one number, and let go", () => {
    const made: ReturnType<typeof sheet>[] = [];
    const L = new MarkLayers(() => (made.push(sheet()), made.at(-1)!));
    const c = sheet();
    expect(L.live(0)).toBe(false);
    L.over(c.ctx, 0);
    expect(made).toHaveLength(0);

    L.put("full", pick([1], false), 400, 200);
    L.show("full", true, 0, false);
    for (let t = 0; t <= MARK_FADE_MS; t += 20) (L.over(c.ctx, t), L.under(c.ctx, t));
    expect(made).toHaveLength(4); // over, under, the one they are made on, the bands
    const drawn = made.reduce((n, x) => n + x.calls.length, 0);
    L.over(c.ctx, 5000);
    expect(made.reduce((n, x) => n + x.calls.length, 0)).toBe(drawn);
    expect([L.level("full", MARK_FADE_MS / 2), L.level("full", 5000), L.moving(5000), L.live(5000)]).toEqual([0.75, 1, false, true]);
    // under the labels that are there already
    c.calls.length = 0;
    L.under(c.ctx, 5000);
    expect(c.calls.filter((x) => x.op === "drawImage").map((x) => x.mode)).toEqual(["destination-over"]);

    // the light ones over them, and back: the full ones are as they were, nothing is made again
    L.put("light", pick([0], true), 400, 200);
    L.show("light", true, 6000, false);
    L.over(c.ctx, 6000 + HINT_FADE_MS);
    const both = made.reduce((n, x) => n + x.calls.length, 0);
    L.show("light", false, 7000, false);
    expect(L.level("light", 7000 + HINT_HOLD_MS - 1)).toBe(1);
    L.over(c.ctx, 7000 + HINT_HOLD_MS + HINT_FADE_MS);
    expect([L.level("light", 8000), L.level("full", 8000)]).toEqual([0, 1]);
    expect(made.reduce((n, x) => n + x.calls.length, 0)).toBe(both);

    L.show("full", false, 9000, true); // 「减少动画」: gone at once
    expect([L.live(9000), L.level("full", 9000)]).toEqual([false, 0]);
    L.rest();
    expect(made.every((x) => x.width === 0 && x.height === 0)).toBe(true);
  });

  it("are gone at once with another picture", () => {
    const L = new MarkLayers(sheet);
    L.put("full", pick([1], false), 400, 200);
    L.show("full", true, 0, true);
    expect(L.level("full", 1)).toBe(1);
    L.cut();
    expect(L.live(1)).toBe(false);
    L.show("full", true, 2, true);
    L.put("full", null, 800, 200); // another size: what there was is of no use
    expect(L.live(3)).toBe(false);
  });
});
