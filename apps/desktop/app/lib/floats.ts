// What floats above the window's page. A plugin's view is a web view of its own over the page:
// nothing of the page can be drawn on top of it, so it is hidden while one of these lies over its
// place, with a picture of it there (docs/plugins.md, section 2.1). What can be somewhere else keeps
// off it: `roomRight`. floats.test.ts holds the list against the style sheets.

export const FLOATS = [
  ".pal-layer",
  ".modal-back",
  ".ctxmenu",
  ".menu",
  ".cmp-menu",
  ".update-card",
  ".filter-panel",
  ".legend-tip",
  ".crumb-error",
  ".toast",
  ".op-toast",
  ".plugin-bubble",
  ".plugin-ring",
  ".fatal",
] as const;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const overlap = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Whether something that floats lies over `place`. */
export function covered(place: Box, root: ParentNode = document): boolean {
  for (const e of root.querySelectorAll(FLOATS.join(","))) {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && overlap(place, r) && getComputedStyle(e).visibility !== "hidden") return true;
  }
  return false;
}

/** Where the window's own part ends at the right: a plugin's panel has what is beyond. */
export function roomRight(): number {
  const r = document.querySelector(".plugin-column:not(.in-tab)")?.getBoundingClientRect();
  return r && r.width > 0 ? r.left : window.innerWidth;
}
