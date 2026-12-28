// How large a plugin's column or strip can be (docs/plugins.md, section 5.3): the user drags it as
// they like, and the picture beside it keeps enough to be seen.

import { tokens } from "@design/tokens";

import { INSPECTOR_MIN } from "@/lib/inspectorWidth";

/** Of the window: what a column or a strip takes at most, and from where on it is the whole page. */
const MOST = 0.7;
export const WHOLE = 0.85;
export const PLUGIN_MIN_HEIGHT = 120;
/** The band between a plugin and the picture (app.css, .plugin-column > .col-resizer). */
const EDGE = 8;
/** What the picture keeps above a strip, with the bars of the window. */
const ABOVE = 260;

const between = (n: number, least: number, most: number) => Math.round(Math.min(Math.max(least, most), Math.max(least, n)));

/** `details`: the width of the column at the other side of the picture. */
export function clampPlugin(size: { width: number; height: number }, room: { w: number; h: number }, details = 0): { width: number; height: number } {
  return {
    width: between(size.width, INSPECTOR_MIN, Math.min(room.w * MOST, room.w - tokens.layout.mapMin - details - EDGE)),
    height: between(size.height, PLUGIN_MIN_HEIGHT, Math.min(room.h * MOST, room.h - ABOVE - EDGE)),
  };
}
