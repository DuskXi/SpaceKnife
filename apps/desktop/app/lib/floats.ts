// What floats above the window's page. A plugin's view is a web view of its own over the page:
// nothing of the page can be drawn on top of it, so it is hidden while one of these lies over its
// place, with a picture of it there (docs/plugins.md, section 2.1). What can be somewhere else keeps
// off it: `room`. floats.test.ts holds the list against the style sheets.

export const FLOATS = [
  ".edge-hint", // (within a list of ours: never over a plugin's view)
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
  ".plugin-zones",
  ".quote-zone",
  ".quote-chip",
  ".fatal",
  ".window-btns", // (in the corner of the title bar: never over a plugin's view)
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

/** The part of the window that is its own: a plugin's column or strip has the rest. */
export function room(): Box {
  const all = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const e = document.querySelector(".plugin-column:not(.in-tab)");
  const r = e?.getBoundingClientRect();
  if (!r || !r.width || !r.height) return all;
  if (e!.classList.contains("at-left")) return { ...all, left: r.right };
  if (e!.classList.contains("at-bottom")) return { ...all, bottom: r.top };
  return { ...all, right: r.left };
}
