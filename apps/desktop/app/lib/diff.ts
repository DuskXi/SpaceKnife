// Compare mode (W6): colour tiers of a change, shared by the treemap, the legend and the lists.

import { DStat } from "@/visual/frame";

import { getUnitBase } from "./format";
import { t } from "./i18n";
import { palette } from "./theme";

/** Lower bounds of tiers 1, 2 and 3 in bytes (tier 0 below the first). */
export type Tiers = [number, number, number];

const STEPS = [1, 3, 8];
const UNITS = ["KB", "MB", "GB"];

/** UI-W6-14/27: 1–3–8 GB; when the largest change is smaller the tiers step down (100 MB, 10 MB, …,
 * 1 KB) until it reaches the top tier, so a folder that changed by a few MB still shows depth (W6 待定 8). */
export function diffTiers(maxAbs: number, base: number = getUnitBase()): { tiers: Tiers; heads: string[] } {
  let unit = 2; // GB
  let mult = 1;
  while (!(unit === 0 && mult === 1) && maxAbs < 8 * mult * base ** (unit + 1)) {
    if (mult === 1) {
      unit--;
      mult = 100;
    } else mult /= 10;
  }
  const scale = mult * base ** (unit + 1);
  const tiers = STEPS.map((s) => s * scale) as Tiers;
  const n = STEPS.map((s) => String(s * mult));
  const heads = [`<${n[0]}`, `${n[0]}–${n[1]}`, `${n[1]}–${n[2]}`, `≥${n[2]} ${UNITS[unit]}`];
  return { tiers, heads };
}

export function tierOf(abs: number, tiers: Tiers): number {
  return abs < tiers[0] ? 0 : abs < tiers[1] ? 1 : abs < tiers[2] ? 2 : 3;
}

/** The growth tiers' colours in the theme on screen, smallest change first. */
export const growColors = (): string[] => [0, 1, 2, 3].map((i) => (palette().treemap.diff.grow as Record<string, string>)[String(i)]!);
/** The shrinkage tiers' colours in the theme on screen, smallest change first. */
export const shrinkColors = (): string[] => [0, 1, 2].map((i) => (palette().treemap.diff.shrink as Record<string, string>)[String(i)]!);

/** The colours of what moved in the theme on screen, the smallest first: as many tiers as shrinkage. */
export const moveColors = (): string[] => [0, 1, 2].map((i) => (palette().treemap.diff.move as Record<string, string>)[String(i)]!);
/** The colour of what moved, by its size (it neither grew nor shrank). */
export const moveColor = (bytes: number, tiers: Tiers): string => moveColors()[Math.min(tierOf(Math.abs(bytes), tiers), 2)]!;

/** It moved, or most of what changed in it did (the `dstat` column). */
export const isMoved = (dstat: number | null | undefined): boolean => dstat != null && dstat >= DStat.MOVED_OUT;

export type ChangeBadge = "new" | "deleted" | "away" | "here";
/** The badge of a row that is on one side only, or moved. */
export function badgeOf(dstat: number | null | undefined): ChangeBadge | null {
  switch (dstat) {
    case DStat.NEW:
      return "new";
    case DStat.DELETED:
      return "deleted";
    case DStat.MOVED_OUT:
      return "away";
    case DStat.MOVED_IN:
      return "here";
    default:
      return null;
  }
}

export const badgeText = (badge: ChangeBadge): string => ({ new: t("新增"), deleted: t("已删除"), away: t("搬走"), here: t("搬来") })[badge];
/** Room a badge takes at the end of a line, in CSS px (its text is measured when it is drawn). */
export const badgeRoom = (badge: ChangeBadge): number => [...badgeText(badge)].reduce((w, c) => w + (c > "\u2e7f" ? 10 : 6), 18);

/** The badge of a row in its picture: what went along with its folder says nothing more than the
 * folder does. `up`: the row of its folder, -1 at the top. */
export function rowBadge(dstat: Uint8Array | null | undefined, row: number, up: number): ChangeBadge | null {
  const st = dstat?.[row];
  return up >= 0 && isMoved(st) && dstat![up] === st ? null : badgeOf(st);
}

/** The number on a block: its signed net change; where things only moved about inside it, how much
 * that was. */
export function changeText(delta: number, size: number, dstat: number | null | undefined, formatDelta: (bytes: number) => string, formatSize: (bytes: number) => string): string {
  return delta === 0 && isMoved(dstat) ? formatSize(size) : formatDelta(delta);
}

/** Growth: four tiers, the biggest change the most prominent; shrinkage: three (≥ 3 GB share the
 * last), UI-W6-14. */
export function diffColor(delta: number, tiers: Tiers): string {
  const t = tierOf(Math.abs(delta), tiers);
  const D = palette().treemap.diff;
  return delta >= 0 ? (D.grow as Record<string, string>)[String(t)]! : (D.shrink as Record<string, string>)[String(Math.min(t, 2))]!;
}

/** Largest absolute change of the blocks that are coloured: by default files, aggregates and
 * collapsed folders (a treemap's open folders are not filled); a visualization says which rows it
 * fills with `filled` (the flame graphs fill every row). */
export function maxChange(delta: BigInt64Array, kind: Uint8Array, filled?: (row: number) => boolean): number {
  let m = 0;
  for (let i = 0; i < delta.length; i++) {
    if (filled ? !filled(i) : kind[i] === 1) continue;
    const a = Math.abs(Number(delta[i]));
    if (a > m) m = a;
  }
  return m;
}
