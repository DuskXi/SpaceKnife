import { afterEach, describe, expect, it } from "vitest";

import type { ThemeName } from "@design/tokens";

import { applyTheme, palette } from "@/lib/theme";
import { paint, Pattern, rgba, STRIDE } from "@/treemap/paint";

import { paintFlame } from "./flame/paint";
import { centreLabel } from "./flamePolar/labels";
import { paintFrame, SLOT, STRIDE as SECTOR_STRIDE } from "./flamePolar/paint";
import { alsoText, entering, inkColors, type KnownRow, knownRows, layOver, lightAt, lightColors, onGround, shedAt, shedRoom } from "./known";
import { polarScene, rectScene } from "./testing/fixtures";
import type { PaintSettings } from "./types";

const settings: PaintSettings = {
  colorMode: "class",
  classIds: ["other", "video", "doc", "archive"],
  classColors: [],
  scanning: false,
  formatSize: (b) => `${b} B`,
  formatInt: (n) => `#${n}`,
  formatDelta: (d) => `${d}`,
  haloLevels: 3,
  hoverHighlight: true,
  selectionShadow: true,
  fontScale: 1,
  levelContrast: 1,
  borderContrast: 1,
  reduced: false,
  diffTiers: null,
};
const paintOptions = { ...settings, dpr: 1, hovered: -1 };
const row = (patch: Partial<KnownRow> = {}): KnownRow => ({ name: "Git repository", part: "whole", power: 1, ...patch });
/** Pattern.GLOW instances of a picture; `at`: the slot the pattern is in. */
const glows = (p: { instances: Float32Array; count: number }, stride: number, at: number) => Array.from({ length: p.count }, (_, i) => p.instances.subarray(i * stride, (i + 1) * stride)).filter((d) => d[at] === Pattern.GLOW);

afterEach(() => void applyTheme("dark"));

type Level = { headerBg: string; headerText: string; headerSub: string };
const levels = (): Level[] => Object.values(palette().treemap.level as unknown as Record<string, Level>);

describe("knownRows", () => {
  // root (0) with the folder sub (2) in it
  const f = rectScene().frame;
  const folder = [...f.kind].findIndex((k, i) => i > 0 && k === f.kind[0]);

  it("lights folders, fainter inside another known place and further in", () => {
    const rows = knownRows(f, new Map([[0, { name: "a", part: "whole" }], [folder, { name: "b", part: "whole" }]]));
    expect(rows.get(0)!.power).toBe(1);
    expect(rows.get(folder)!.power).toBe(f.parent[folder] === 0 ? 0.7 : 1);
    expect(knownRows(f, new Map([[folder, { name: "b", part: "link" }]])).get(folder)!.power).toBe(0.45);
  });

  it("never a file", () => {
    const file = [...f.kind].findIndex((k) => k !== f.kind[0]);
    expect(knownRows(f, new Map([[file, { name: "x", part: "whole" }]])).size).toBe(0);
  });

  it("many of them are fainter, but for the four largest", () => {
    const n = 20;
    const many = { count: n, kind: new Uint8Array(n).fill(f.kind[0]!), parent: new Int32Array(n).fill(-1), size: BigInt64Array.from({ length: n }, (_, i) => BigInt(1000 - i)) } as unknown as Parameters<typeof knownRows>[0];
    const powers = [...knownRows(many, new Map(Array.from({ length: n }, (_, i) => [i, { name: "x", part: "whole" as const }]))).values()].map((k) => k.power);
    expect(powers.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(Math.max(...powers.slice(4))).toBeLessThan(0.7);
    expect(Math.min(...powers)).toBeGreaterThanOrEqual(0.55);
  });
});

describe.each(["dark", "light"] as ThemeName[])("in the %s theme", (theme) => {
  it("leaves every header's name and size readable", () => {
    applyTheme(theme);
    for (const lvl of levels())
      for (const ground of [rgba(lvl.headerBg), rgba(palette().treemap.halo.bg)]) {
        const texts = [lvl.headerText, lvl.headerSub].map((ink) => ({ ink, x: 6, away: 8 }));
        const a = shedRoom(ground, texts, 320, 20, 0.2 * 1.15);
        for (const t of texts) {
          const under = layOver(lightAt(lightColors(), t.x, 320), shedAt(t.x, 320, t.away, 20, a), ground);
          expect(onGround(t.ink, under), `${t.ink} on ${lvl.headerBg}`).toBeGreaterThanOrEqual(Math.min(4.5, onGround(t.ink, ground)) - 1e-6);
        }
      }
  });

  it("says what a place is in the light's colours only where these can be read", () => {
    applyTheme(theme);
    for (const lvl of levels()) {
      const a = alsoText("x", "500 10px x", rgba(lvl.headerBg), lvl.headerText);
      for (const c of inkColors()) expect(onGround(c, rgba(lvl.headerBg)), `${c} on ${lvl.headerBg}`).toBeGreaterThanOrEqual(4.5);
      expect(a.inks).toBeDefined();
    }
    expect(alsoText("x", "500 10px x", rgba("#808080"), "#fff").inks).toBeUndefined();
  });
});

it("gives way where a text would not be readable", () => {
  const grey = rgba("#767676"); // white on it is 4.54:1
  expect(shedRoom(grey, [{ ink: "#ffffff", x: 0, away: 0 }], 320, 20, 0.5)).toBeLessThan(0.06);
  expect(shedRoom(rgba("#000000"), [{ ink: "#ffffff", x: 0, away: 0 }], 320, 20, 0.2)).toBe(0.2);
});

it("lights up quickly, settles slowly, and ends where it stays", () => {
  expect(entering(0)).toBe(0);
  expect(entering(0.3)).toBeCloseTo(1.5);
  expect(entering(1)).toBe(1);
  expect(entering(0.6)).toBeGreaterThan(1);
});

describe("the pictures", () => {
  it("carry one light per known folder, and none without", () => {
    const rect = rectScene().frame;
    const sub = [...rect.kind].findIndex((k, i) => i > 0 && k === rect.kind[0]);
    const tree = { ...rect, known: new Map([[sub < 0 ? 0 : sub, row()]]) } as typeof rect;
    expect(glows(paint(rect, paintOptions), STRIDE, 19)).toHaveLength(0);
    const lit = glows(paint(tree, paintOptions), STRIDE, 19);
    expect(lit).toHaveLength(1);
    expect(lit[0]![23]).toBe(0);
    const fresh = { ...rect, known: new Map([[sub < 0 ? 0 : sub, row({ fresh: true })]]) } as typeof rect;
    expect(glows(paint(fresh, paintOptions), STRIDE, 19)[0]![23]).toBe(1);

    const flame = rectScene({ layout: "flame.v1" }).frame;
    const bar = [...flame.names].indexOf("sub");
    expect(glows(paintFlame({ ...flame, known: new Map([[bar, row()]]) } as typeof flame, settings), STRIDE, 19)).toHaveLength(1);

    const polar = polarScene().frame;
    const sector = [...polar.names].indexOf("sub");
    const p = paintFrame({ ...polar, known: new Map([[sector, row({ part: "link" })]]) } as typeof polar, settings);
    const [g] = glows({ instances: p.instances, count: p.count }, SECTOR_STRIDE, SLOT.shape + 1);
    expect(g).toBeDefined();
    expect(g![SLOT.border + 3]).toBe(0); // a further folder of the place: the line alone
  });

  it("say in the middle of the polar flame graph what the hovered sector is", () => {
    const f = polarScene().frame;
    const i = [...f.names].indexOf("sub");
    const lines = (known: typeof f.known) => centreLabel({ ...f, known }, settings, i)!.lines.map((l) => l.text);
    expect(lines(null)).not.toContain("Git repository");
    expect(lines(new Map([[i, row()]]))).toContain("Git repository");
    expect(lines(new Map([[i, row({ part: "link" })]]))).not.toContain("Git repository");
  });

  it("say what a treemap folder is after its size", () => {
    const rect = rectScene().frame;
    const p = paint({ ...rect, known: new Map([[0, row()]]) } as typeof rect, paintOptions);
    expect(p.texts.filter((t) => t.also).map((t) => t.also!.text)).toEqual(["Git repository"]);
  });
});
