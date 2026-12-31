// What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
// section 5.6). The backend found the blocks; whether it is the moment for it is seen here. It is
// a light on what is there: nothing is changed, and whatever the user does in the window ends it.

import type { PluginAskEvent, PluginHover } from "@/protocol/generated";
import { fmtPct, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { call } from "@/state/actions";
import { leftOut } from "@/state/leftOut";
import { lightUp } from "@/state/marks";
import { pluginInSight } from "@/state/plugins";
import { activeTab, focusedViewId, get, type Hint, subscribe } from "@/state/store";
import { partLabel } from "@/visual/inside";

/** Not heard of again for so long: whatever the page was about is over. */
const LASTS_MS = 10_000;
/** A block that went on or out so often within this time doesn't go out again for as long: three times
 *  is what people who are sensitive to light can take. */
const FLICKER = { changes: 5, ms: 1000 };

/** the view that is lit now */
let lit = "";
let timer: ReturnType<typeof setTimeout> | undefined;
/** The pointer is over the window's own page: what lights up then is the user's to say. */
let pointerHere = false;
/** They did something there, by key too: till the pointer or the keyboard is with the plugin again. */
let theirs = false;
/** the blocks that are lit, when each went on or out in the last moments, and till when they are held
 *  as they are; what the page said last, for the end of that */
let on = new Set<string>();
const changes = new Map<string, number[]>();
let held = 0;
let after: ReturnType<typeof setTimeout> | undefined;

export function endHover(): void {
  clearTimeout(timer);
  clearTimeout(after);
  if (on.size) note(new Set());
  next = null;
  shown = "";
  if (lit) lightUp(lit, null);
  lit = "";
}

/** What is lit next, when the picture is ready for it: a hand goes down a chart faster than a large
 *  picture is drawn, and each one drawn in between would only be waited for. */
let next: Hint | null = null;
/** what is lit, as a text: the same again is not drawn again */
let shown = "";
function light(viewId: string, what: Hint, again: boolean): void {
  lit = viewId;
  if (!again) {
    clearTimeout(timer);
    timer = setTimeout(endHover, LASTS_MS);
  }
  const waits = next !== null;
  next = what;
  if (waits) return;
  requestAnimationFrame(() => {
    const [now, text] = [next, JSON.stringify(next)];
    next = null;
    if (!now || !lit || text === shown) return;
    shown = text;
    lightUp(lit, now);
  });
}

/** WebKit says nothing when the pointer goes over to the plugin's page, which is a view of its own. On Linux
 *  the last that the window hears of it is a move to a point where that page lies, and that up to a frame
 *  later than the plugin; on macOS it hears of every move there. Elsewhere the pointer leaves the window's
 *  page (`pointerleave`), and nothing of this applies. */
const saysNothing = (): boolean => ["linux", "darwin"].includes(window.sk?.platform ?? "");
/** Such a move. Where it was is what counts, not what of the window's is there: the edge that makes the
 *  column wider lies over the first pixels. Not while the page is covered or put away: its place is the
 *  window's own then. Nor with a button held: what is dragged is the window's, till it is let go. */
function wentOver(e: Event): boolean {
  if (!saysNothing() || !get().pluginOnTop || (e.type !== "pointermove" && e.type !== "pointerup")) return false;
  const { clientX: x, clientY: y, buttons } = e as PointerEvent;
  const r = document.querySelector(".plugin-place")?.getBoundingClientRect();
  // (in whole pixels, as the shell was told where to put the view)
  return !buttons && !!r && x >= Math.round(r.left) && x < Math.round(r.right) && y >= Math.round(r.top) && y < Math.round(r.bottom);
}

/** Whatever happens in the window's own page; the pointer moving into it is enough. */
export function noteForHover(e: Event): void {
  if (!e.isTrusted) return;
  if (wentOver(e)) return pointerAway();
  if (e.type.startsWith("pointer") || e.type === "wheel") pointerHere = true;
  if (e.type === "pointerdown" || e.type === "wheel" || e.type === "keydown") theirs = true;
  if (lit) endHover();
}
/** The pointer has left the window's own page: to the plugin's, or out of the window. */
export function pointerAway(): void {
  pointerHere = theirs = false;
}
// the keyboard went to the plugin's page
if (typeof window !== "undefined") window.addEventListener("blur", () => (theirs = false));

function may(h: PluginHover): boolean {
  const s = get();
  const tab = activeTab(s);
  if (!pluginInSight(s) || pointerHere || theirs) return false;
  if (tab.kind !== "scan" || tab.compare || focusedViewId(s) !== h.view_id) return false;
  return !s.paletteOpen && !s.menu && !document.querySelector(".modal-back, .menu, .ctxmenu");
}

/** Whether to leave what is lit as it is: some block of it goes on and out again and again, whatever is
 *  lit beside it (section 5.6: a picture that flickers can harm people). */
function flickers(next: Set<string>): boolean {
  const now = Date.now();
  if (now < held) return true;
  const recent = (k: string) => (changes.get(k) ?? []).filter((x) => x > now - FLICKER.ms).length;
  // (lit, it stands still; it doesn't come on for another time either)
  if (differ(next).some((k) => recent(k) >= FLICKER.changes)) {
    held = now + FLICKER.ms;
    return true;
  }
  note(next);
  return false;
}
const differ = (next: Set<string>): string[] => [...on, ...next].filter((k) => !(on.has(k) && next.has(k)));
function note(next: Set<string>): void {
  const now = Date.now();
  for (const [k, at] of changes) if (at.at(-1)! < now - FLICKER.ms) changes.delete(k);
  for (const k of differ(next)) changes.set(k, [...(changes.get(k) ?? []), now].slice(-FLICKER.changes));
  on = next;
}
const blocks = (h: PluginHover): Set<string> => new Set([...h.nodes, ...h.inside.map((i) => i.key)].map(String).concat(h.special || []));

/** What the program says of it in a corner of the picture. */
function words(h: PluginHover, name: string): string {
  if (h.finding) return t("正在找插件「{name}」指着的…", { name });
  if (h.late && h.reading) return t("插件「{name}」指着的，图上一时找不到：SpaceKnife 正在重读磁盘，过一会儿再指一次", { name });
  if (h.late) return t("插件「{name}」指着的，图上一时找不到：图还没跟上刚才的变化，过一会儿再指一次", { name });
  const size = fmtSize(h.total);
  if (!h.nodes.length && !h.inside.length && !(h.special && h.total)) {
    if (h.outside) return t("插件「{name}」指着的不在现在放大的这个文件夹里", { name });
    if (h.missing) return t("插件「{name}」指着的不在这次扫描里", { name });
    if (h.hidden) return t("插件「{name}」指着的：{where}", { name, where: leftOut(h.view_id) });
    return t("插件「{name}」指着的一共 {size}，在每一块里都太少，没有标出来", { name, size });
  }
  const share = h.total > 0 ? h.seen / h.total : 1;
  const all = share > 0.99 ? t("插件「{name}」指着的一共 {size}", { name, size }) : t("插件「{name}」指着的一共 {size}，图上亮着其中 {share}", { name, size, share: fmtPct(h.seen, h.total) });
  return h.inside.length ? t("{all}。条纹铺多少，就占那一块多少", { all }) : all;
}

/** What is lit is of a tree that has changed since: other numbers for all of it, or for some of that. */
function outdated(viewId: string): boolean {
  const { hint, info, frame } = get().views[viewId] ?? {};
  return !!hint && (hint.generation !== info?.generation || hint.nodes.some((k) => frame?.rowOf(k) === -1));
}

/** So long for word that the pointer isn't here any more, before the plugin is told no. Whatever the no is
 *  for: from how soon it comes a page could tell what the user has just done here. */
const LATE_MS = 40;
/** how often a page asked so far */
let asked = 0;

/** `sk.view.hover` of a plugin's page. What is lit stays through a file change: an answer for the
 *  numbering before is drawn where that picture had it (components/visual/Host.vue), and while the
 *  same is looked for again in the tree numbered anew, it isn't taken back. */
export async function hoverForPlugin(ev: PluginAskEvent, name: string): Promise<void> {
  const h = ev.hover;
  const mine = ++asked;
  const answer = async (lit: boolean): Promise<void> => {
    if (!h!.finding && !h!.late) await call("plugin.answer", { view: ev.view, request: ev.request, path: null, hovered: { lit } }).catch(() => undefined);
  };
  if (h?.view_id && !may(h) && saysNothing()) {
    await new Promise((r) => setTimeout(r, LATE_MS));
    if (mine !== asked) return answer(false); // it asked for something else since
  }
  clearTimeout(after);
  if (!h?.view_id) {
    if (lit && flickers(new Set())) after = setTimeout(endHover, held - Date.now()); // out all the same, later
    else endHover();
    return;
  }
  // of a new picture, by the program itself: only what is lit still, and for no longer than it would be
  let ok = may(h) && (!h.again || lit === h.view_id);
  if (ok && h.finding && lit === h.view_id && outdated(h.view_id)) return;
  const inside = h.inside.map((i) => ({ node: i.key, part: i.part, label: i.name ? partLabel(i, h.levels) : undefined }));
  const what: Hint = { generation: h.generation, nodes: h.nodes, inside, special: (h.special || undefined) as "free" | undefined, color: h.color || undefined, by: name, says: words(h, name) };
  if (!ok || (lit && lit !== h.view_id)) endHover(); // (or it was another picture)
  if (ok && (h.finding || h.late || !flickers(blocks(h)))) light(h.view_id, what, h.again);
  else if (!lit) ok = false; // (it went on and out too often: not again for a moment)
  await answer(ok);
}

// put away, closed, or another tab
subscribe((s) => {
  if (lit && (!pluginInSight(s) || focusedViewId(s) !== lit)) endHover();
});
