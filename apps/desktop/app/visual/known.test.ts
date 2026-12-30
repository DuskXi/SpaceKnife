import { afterEach, describe, expect, it } from "vitest";

import type { ThemeName } from "@design/tokens";

import { applyTheme, palette } from "@/lib/theme";
import { paint, Pattern, rgba, STRIDE } from "@/treemap/paint";

import { paintFlame } from "./flame/paint";
import { centreLabel } from "./flamePolar/labels";
import { paintFrame, SLOT, STRIDE as SECTOR_STRIDE } from "./flamePolar/paint";
import { alsoText, BAR, barColor, entering, inkColors, hasRoom, type KnownRow, type KnownSpot, layOver, lightAt, lightColors, MOST, onGround, type PickOptions, pickKnown, shedAt, shedRoom } from "./known";
import { Kind } from "./frame";
import { encodeFrame, polarScene, rectScene } from "./testing/fixtures";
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

describe("pickKnown", () => {
  /** [node, parent row, size, x, y, w, h, name, folded?] */
  type R = [number, number, number, [number, number, number, number], string, boolean?];
  const frame = (rows: R[]) => encodeFrame("drawlist.v1", rows.map(([node, parent, size, geo, name, folded]) => ({ key: node, node, parent, kind: folded ? Kind.COLLAPSED : Kind.FOLDER, depth: parent < 0 ? 1 : 2, geo, size: BigInt(size), name }))).frame;
  const spot = (id: string, kind: string, more: Partial<KnownSpot> = {}): KnownSpot => ({ place: `${id} ${Math.random()}`, id, kind, name: id, part: "whole", project: id.endsWith("project"), ...more });
  const o: PickOptions = { fontScale: 1, was: new Set(), several: (name, projects) => (projects ? "projects" : `several ${name}`) };
  const pick = (rows: R[], spots: Record<number, KnownSpot>, more: Partial<PickOptions> = {}) => pickKnown(frame(rows), new Map(Object.entries(spots).map(([i, k]) => [Number(i), k])), { ...o, ...more });
  const shown = (p: ReturnType<typeof pick>) => [...p.rows].map(([i, k]) => `${i} ${k.name}${k.part === "link" ? " link" : ""}`);

  it("lights only what it can write on", () => {
    const rows: R[] = [[1, -1, 900, [0, 0, 300, 200], "Docker"], [2, -1, 800, [300, 0, 90, 200], "node_modules"], [3, -1, 700, [400, 0, 60, 24], "uv", true], [4, -1, 90000, [0, 300, 900, 600], "the rest"]];
    expect(shown(pick(rows, { 0: spot("docker", "vm"), 1: spot("packages", "dev"), 2: spot("uv-cache", "cache") }))).toEqual(["0 docker"]);
    expect(shown(pick(rows, { 0: spot("docker", "vm") }, { fontScale: 4 }))).toEqual([]);
  });

  it("lights a large part of the picture without its name: pointing at it tells", () => {
    const rows: R[] = [[1, -1, 40, [0, 0, 120, 200], "Tencent Files"], [2, -1, 960, [130, 0, 900, 600], "the rest"]];
    const chat = { 0: spot("the chat files of QQ", "chat") };
    expect(shown(pick(rows, chat))).toEqual(["0 the chat files of QQ"]);
    // a small part of it, and a block that is too small to be looked at
    expect(shown(pick([[1, -1, 10, [0, 0, 120, 200], "Tencent Files"], rows[1]!], chat))).toEqual([]);
    expect(shown(pick([[1, -1, 40, [0, 0, 60, 200], "Tencent Files"], rows[1]!], chat))).toEqual([]);
  });

  it("makes several side by side one, and never lights a single project", () => {
    const home: R = [1, -1, 1000, [0, 0, 600, 400], "work"];
    const inside = (n: number): R[] => Array.from({ length: n }, (_, i): R => [10 + i, 0, 300 - i, [0, 40 * i, 500, 40], `p${i}`]);
    const projects = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, spot(i % 2 ? "cargo-project" : "project", "dev")]));
    expect(shown(pick([home, ...inside(4)], projects(4)))).toEqual(["0 projects"]);
    expect(shown(pick([home, ...inside(2)], projects(2)))).toEqual([]);
    // three small ones in a home: they don't say what it is
    const small = (n: number): R[] => Array.from({ length: n }, (_, i): R => [10 + i, 0, 50 - i, [0, 40 * i, 500, 40], `.ext${i}`]);
    expect(shown(pick([home, ...small(3)], Object.fromEntries([1, 2, 3].map((i) => [i, spot("extensions", "dev")]))))).toEqual(["1 extensions", "2 extensions", "3 extensions"]);
    expect(shown(pick([home, ...small(3)], projects(3)))).toEqual([]);
    const models = Object.fromEntries([1, 2, 3].map((i) => [i, spot("model", "ai")]));
    expect(shown(pick([home, ...inside(3)], models))).toEqual(["0 several model"]);
    expect(shown(pick([home, ...inside(2)], { 1: spot("model", "ai"), 2: spot("model", "ai") }))).toEqual(["1 model", "2 model"]);
  });

  it("leaves out the parts of a lit one, and makes something else in it fainter", () => {
    const rows: R[] = [[1, -1, 900, [0, 0, 600, 400], "Launcher"], [2, 0, 500, [0, 20, 400, 300], "Game"], [3, 0, 300, [400, 20, 200, 300], "cache"]];
    const p = pick(rows, { 0: spot("launcher", "game"), 1: spot("game", "game"), 2: spot("shaders", "cache") });
    expect(shown(p)).toEqual(["0 launcher", "2 shaders"]);
    expect(p.rows.get(2)!.power).toBeLessThan(p.rows.get(0)!.power);
    // an outer one that can't say what it is doesn't take the light from the inner one
    expect(shown(pick([[1, -1, 900, [0, 0, 60, 400], "Launcher"], [2, 0, 500, [100, 20, 400, 300], "Game"]], { 0: spot("launcher", "game"), 1: spot("game", "game") }))).toEqual(["1 game"]);
  });

  it("lights eight at most, the largest, and keeps one that was lit while it is nearly as large", () => {
    const rows = Array.from({ length: 12 }, (_, i): R => [i + 1, -1, 1000 - 10 * i, [0, 30 * i, 500, 30], `f${i}`]);
    const spots = Object.fromEntries(rows.map((_, i) => [i, { ...spot(`cache${i}`, "cache"), place: `place ${i}` }]));
    const p = pick(rows, spots);
    expect([...p.rows.keys()]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(p.lit.size).toBe(MOST);
    expect([...pick(rows, spots, { was: new Set(["place 8"]) }).rows.keys()]).toContain(8);
  });

  it("carries the line on through the further folders of a lit place, not of one that isn't", () => {
    const rows: R[] = [[1, -1, 900, [0, 0, 600, 400], "Steam"], [2, 0, 800, [0, 20, 600, 380], "steamapps"], [3, -1, 100, [0, 400, 50, 60], "Epic"], [4, 2, 90, [0, 420, 50, 40], "in"]];
    const spots = { 0: spot("steam", "game", { place: "s" }), 1: spot("steam", "game", { place: "s", part: "link" }), 2: spot("epic", "game", { place: "e" }), 3: spot("epic", "game", { place: "e", part: "link" }) };
    expect(shown(pick(rows, spots))).toEqual(["0 steam", "1 steam link"]);
  });

  it("needs a wide sector", () => {
    const f = polarScene().frame;
    const i = [...f.names].indexOf("sub");
    expect(hasRoom(f, i, "Git", { fontScale: 1 })).toBe(true);
    expect(hasRoom(f, i, "Git", { fontScale: 20 })).toBe(false);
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

describe("marked flat (appearance.known_mark)", () => {
  const rect = rectScene().frame;
  const flame = rectScene({ layout: "flame.v1" }).frame;
  const polar = polarScene().frame;
  const at = (f: { names: string[] }) => [...f.names].indexOf("sub");
  const known = (i: number, mark: KnownRow["mark"]) => new Map([[i, row({ mark })]]);

  it.each(["bar", "name"] as const)("%s: no light in any picture", (mark) => {
    expect(glows(paint({ ...rect, known: known(at(rect), mark) } as typeof rect, paintOptions), STRIDE, 19)).toHaveLength(0);
    expect(glows(paintFlame({ ...flame, known: known(at(flame), mark) } as typeof flame, settings), STRIDE, 19)).toHaveLength(0);
    const p = paintFrame({ ...polar, known: known(at(polar), mark) } as typeof polar, settings);
    expect(glows({ instances: p.instances, count: p.count }, SECTOR_STRIDE, SLOT.shape + 1)).toHaveLength(0);
  });

  it("the bar is in front of the name, which moves over for it, in every picture", () => {
    const named = (mark: KnownRow["mark"]) => ({
      rect: paint({ ...rect, known: known(at(rect), mark) } as typeof rect, paintOptions).texts.find((t) => t.row === at(rect) && t.text === "sub")!,
      flame: paintFlame({ ...flame, known: known(at(flame), mark) } as typeof flame, settings).texts.find((t) => t.row === at(flame) && t.text === "sub")!,
    });
    const [bar, name] = [named("bar"), named("name")];
    for (const k of ["rect", "flame"] as const) {
      expect(bar[k].bar, k).toBeDefined();
      expect(bar[k].x + bar[k].bar!.dx, k).toBe(name[k].x);
      expect(bar[k].x, k).toBe(name[k].x + BAR.room);
      expect(bar[k].maxWidth, k).toBe(name[k].maxWidth - BAR.room);
      expect(name[k].bar, k).toBeUndefined();
    }
    const label = (mark: KnownRow["mark"]) => paintFrame({ ...polar, known: known(at(polar), mark) } as typeof polar, settings).labels.find((l) => l.row === at(polar));
    expect(label("bar")?.bar).toMatchObject({ w: BAR.w, h: BAR.h, room: BAR.room });
    // a sector has no room for the words: its own name has their colour
    expect(label("name")?.bar).toBeUndefined();
    expect(label("name")?.lines[0]!.color).toBe(inkColors()[0]);
  });

  it("the words have one colour, that can be read", () => {
    for (const theme of ["dark", "light"] as ThemeName[]) {
      applyTheme(theme);
      for (const l of levels().filter((x) => x.headerBg)) {
        const a = alsoText("x", "500 10px x", rgba(l.headerBg), l.headerText, "bar");
        expect(a.inks).toBeUndefined();
        expect(a.color).toBe(inkColors()[0]);
        const bar = barColor(row({ mark: "bar" }), rgba(l.headerBg), l.headerText)!;
        expect(bar).toBe(theme === "dark" ? palette().visual.known.light[1] : inkColors()[0]);
        expect(onGround(bar, rgba(l.headerBg))).toBeGreaterThanOrEqual(3);
      }
      // on a ground that swallows them: in the block's own ink
      const own = rgba(inkColors()[0]);
      expect(alsoText("x", "500 10px x", own, "#010203", "bar").color).toBe("#010203");
      if (theme === "dark") expect(barColor(row({ mark: "bar" }), own, "#010203")).toBe("#010203");
    }
    expect(barColor(row({ mark: "name" }), rgba("#000000"), "#fff")).toBeUndefined();
    expect(barColor(row({ mark: "bar", part: "link" }), rgba("#000000"), "#fff")).toBeUndefined();
    expect(barColor(undefined, rgba("#000000"), "#fff")).toBeUndefined();
  });

  it("picks what it can mark: the further folders have nothing, and words need room", () => {
    const rows = [[1, -1, 40, [0, 0, 120, 200], "Tencent Files"], [2, 0, 38, [4, 20, 110, 170], "nt_qq"], [3, -1, 960, [130, 0, 900, 600], "the rest"]] as const;
    const f = encodeFrame("drawlist.v1", rows.map(([node, parent, size, geo, name]) => ({ key: node, node, parent, kind: Kind.FOLDER, depth: parent < 0 ? 1 : 2, geo: [...geo] as [number, number, number, number], size: BigInt(size), name }))).frame;
    const spots = new Map<number, KnownSpot>([
      [0, { place: "qq", id: "qq", kind: "chat", name: "the chat files of QQ", part: "whole", project: false }],
      [1, { place: "qq", id: "qq", kind: "chat", name: "the chat files of QQ", part: "link", project: false }],
    ]);
    const pick = (mark: "light" | "bar" | "name") => [...pickKnown(f, spots, { fontScale: 1, mark, was: new Set(), several: (n) => n }).rows].map(([i, k]) => [i, k.part, k.mark, k.fresh]);
    expect(pick("light")).toEqual([[0, "whole", undefined, true], [1, "link", undefined, true]]);
    expect(pick("bar")).toEqual([[0, "whole", "bar", undefined]]);
    expect(pick("name")).toEqual([]);
  });
});
