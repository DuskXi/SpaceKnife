// `v-point`: the row lights the blocks of the picture it stands for while the pointer or the keyboard
// is on it (state/pointAt.ts). In a row there may be others: the innermost counts, and out of it the
// one around it again. The other way round, the pointer on a block of the picture points out the rows
// that stand for it (state/under.ts).

import { type Directive, getCurrentInstance, onBeforeUnmount } from "vue";

import { pointAt, pointAway, pointChanged, type Row, type Stands } from "@/state/pointAt";
import { addRow, dropRow, rowsChanged } from "@/state/under";

/** null: this row stands for nothing in the picture. */
export type Point = ({ view: string | null | undefined; name?: string } & Stands) | null;

const rows = new WeakMap<Element, Row>();

function read(row: Row, p: Point): void {
  const { view, name, ...stands } = p ?? { view: "" };
  row.view = view ?? "";
  row.name = name;
  row.stands = p && view ? stands : null;
}
/** The row an element is in. */
function rowAt(at: EventTarget | null): Row | null {
  for (let e = at instanceof Element ? at : null; e; e = e.parentElement) {
    const row = rows.get(e);
    if (row?.stands) return row;
  }
  return null;
}
/** Between two rows: what the pointer is on there, and how long that is no leaving. */
let gap: { in: Element; timer: ReturnType<typeof setTimeout> } | null = null;
const GAP_MS = 250;
function endGap(): void {
  if (!gap) return;
  clearTimeout(gap.timer);
  gap = null;
  document.removeEventListener("mouseover", inGap, true);
}
const inGap = (e: Event) => e.target instanceof Node && !gap?.in.contains(e.target) && go(e.target);

function go(to: EventTarget | null): void {
  endGap();
  const row = rowAt(to);
  if (row) pointAt(row);
  else pointAway();
}
const enter = (e: Event) => go(e.currentTarget);
function leave(e: Event): void {
  const to = (e as MouseEvent).relatedTarget;
  // onto what is around the row, which is no row itself: the next one may come at once, and it goes
  // on then as if there were no gap. Out of there it has left.
  const around = to instanceof Element && to !== document.body && to !== document.documentElement && to.contains(e.currentTarget as Node);
  if (!around || rowAt(to)) return go(to);
  endGap();
  gap = { in: to, timer: setTimeout(() => go(null), GAP_MS) };
  document.addEventListener("mouseover", inGap, true);
}
// a click leaves the focus behind, and coming back to the window brings it back: not the keyboard
const focus = (e: Event) => e.target instanceof Element && e.target.matches(":focus-visible") && go(e.target);
const blur = (e: Event) => go((e as FocusEvent).relatedTarget);

/** For a list that has the focus as a whole and moves a current row in it: that row, while it is. */
export function usePoint(): { at(p: Point, ms?: number): void; away(): void } {
  let row: Row | null = null;
  const away = (): void => {
    if (row) pointAway(row);
    row = null;
  };
  if (getCurrentInstance()) onBeforeUnmount(away);
  return {
    at(p, ms) {
      const next: Row = { view: "", stands: null };
      read(next, p);
      if (!next.stands) return away();
      if (row && row.view === next.view && JSON.stringify(row.stands) === JSON.stringify(next.stands)) return;
      row = next;
      pointAt(row, ms);
    },
    away,
  };
}

export const vPoint: Directive<HTMLElement, Point> = {
  mounted(el, { value }) {
    const row: Row = { view: "", stands: null };
    read(row, value);
    rows.set(el, row);
    addRow(el, row);
    rowsChanged();
    el.addEventListener("mouseenter", enter);
    el.addEventListener("mouseleave", leave);
    el.addEventListener("focusin", focus);
    el.addEventListener("focusout", blur);
  },
  updated(el, { value }) {
    const row = rows.get(el);
    if (!row) return;
    read(row, value);
    pointChanged(row);
    rowsChanged();
  },
  beforeUnmount(el) {
    const row = rows.get(el);
    rows.delete(el);
    dropRow(el);
    if (row) pointAway(row);
  },
};
