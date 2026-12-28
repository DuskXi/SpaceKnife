// How the pictures show what is not (only) on this computer (docs/places.md): the folder a cloud
// service keeps in sync carries its icon and an edge in the cloud tone; a place the scan did not go
// into, and a file whose contents are only online, are drawn hollow (striped, a dashed edge) instead
// of solid; a file partly downloaded is solid (it takes that space here) with the cloud's icon. The same rules for blocks, bars and sectors; the texts are the hover card's.

import { icons } from "@design/icons";

import { PLACE_ICON, type PlaceTone } from "@/lib/places";
import { palette } from "@/lib/theme";

import { Flag, Kind } from "./frame";

export interface RowPlace {
  tone: PlaceTone;
  /** not solid: nothing of it (or not all) is here */
  hollow: boolean;
  /** the design icon's outlines (16 × 16) */
  icon: LabelIcon;
}

/** An icon drawn in front of a label's first line. */
export interface LabelIcon {
  d: string;
  dashed: boolean;
}

/** An icon of the design set as one path (its `<path>` elements). */
const pathOf = (name: keyof typeof icons): string => (icons[name].match(/ d="([^"]+)"/g) ?? []).map((d) => d.slice(4, -1)).join(" ");
const ICON: Record<PlaceTone | "drive", LabelIcon> = {
  net: { d: pathOf(PLACE_ICON.net), dashed: false },
  cloud: { d: pathOf(PLACE_ICON.cloud), dashed: false },
  other: { d: pathOf(PLACE_ICON.other), dashed: true },
  drive: { d: pathOf(PLACE_ICON.other), dashed: false },
};

const ANY = Flag.SYNCED | Flag.ONLINE | Flag.NOT_ENTERED | Flag.AWAY;

/** What a row is, by its flags; null for an ordinary one. */
export function rowPlace(kind: number, flags: number): RowPlace | null {
  if (!(flags & ANY) || kind > Kind.COLLAPSED) return null;
  if (flags & Flag.NOT_ENTERED) {
    const away = (flags & Flag.AWAY) !== 0;
    return { tone: away ? "net" : "other", hollow: true, icon: away ? ICON.net : ICON.drive };
  }
  if (flags & Flag.ONLINE && !(kind === Kind.FILE && flags & Flag.SYNCED)) return { tone: "cloud", hollow: true, icon: ICON.cloud };
  if (flags & Flag.SYNCED) return { tone: "cloud", hollow: false, icon: ICON.cloud };
  return { tone: "net", hollow: false, icon: ICON.net };
}

/** The tone's colour in the theme on screen. */
export const placeColor = (tone: PlaceTone): string => palette().color.place[tone];

/** An icon's side and what it takes off a label's width, in CSS px at 100 % text. */
export const ICON_SIZE = 11;
export const ICON_ROOM = 15;

/** Draw an icon `size` px wide with its top-left corner at x, y. */
export function drawLabelIcon(ctx: CanvasRenderingContext2D, icon: LabelIcon, x: number, y: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 16, size / 16);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.7;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (icon.dashed) ctx.setLineDash([2.1, 2.1]);
  ctx.stroke(new Path2D(icon.d));
  ctx.restore();
}
