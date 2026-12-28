// What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
// section 5.6). The backend found the blocks; whether it is the moment for it is seen here. It is
// a light on what is there: nothing is changed, and whatever the user does in the window ends it.

import type { PluginAskEvent, PluginHover } from "@/protocol/generated";
import { fmtPct, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { call } from "@/state/actions";
import { lightUp } from "@/state/marks";
import { pluginInSight } from "@/state/plugins";
import { activeTab, focusedViewId, get, type Hint, subscribe } from "@/state/store";

/** Not heard of again for so long: whatever the page was about is over. */
const LASTS_MS = 10_000;
/** The same coming back so often within this time is a flicker, not somebody going down a list. */
const FLICKER = { times: 3, ms: 1000 };

/** the view that is lit now */
let lit = "";
let timer: ReturnType<typeof setTimeout> | undefined;
/** The pointer is over the window's own page: what lights up then is the user's to say. */
let pointerHere = false;
/** They did something there, by key too: till the pointer or the keyboard is with the plugin again. */
let theirs = false;
/** what was lit in the last moments, and since when it is held as it is */
let lately: { what: string; at: number }[] = [];
let held = 0;

export function endHover(): void {
  clearTimeout(timer);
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
  if (lit !== viewId) endHover();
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

/** Whatever happens in the window's own page; the pointer moving into it is enough. */
export function noteForHover(e: Event): void {
  if (!e.isTrusted) return;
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

/** Whether to leave what is lit as it is: this comes back again and again (section 5.6: a picture
 *  that flickers can harm people). */
function flickers(what: string): boolean {
  const now = Date.now();
  if (now < held) return true;
  lately = lately.filter((l) => now - l.at < FLICKER.ms);
  if (lately.at(-1)?.what === what) return false;
  lately.push({ what, at: now });
  if (lately.filter((l) => l.what === what).length <= FLICKER.times) return false;
  held = now + FLICKER.ms;
  return true;
}

/** What the program says of it in a corner of the picture. */
function words(h: PluginHover, name: string): string {
  if (h.finding) return t("正在找插件「{name}」指着的…", { name });
  const size = fmtSize(h.total);
  if (!h.nodes.length && !h.inside.length && !(h.special && h.total)) {
    if (h.outside) return t("插件「{name}」指着的不在现在放大的这个文件夹里", { name });
    if (h.missing) return t("插件「{name}」指着的不在这次扫描里", { name });
    return t("插件「{name}」指着的一共 {size}，在每一块里都太少，没有标出来", { name, size });
  }
  const share = h.total > 0 ? h.seen / h.total : 1;
  const all = share > 0.99 ? t("插件「{name}」指着的一共 {size}", { name, size }) : t("插件「{name}」指着的一共 {size}，图上亮着其中 {share}", { name, size, share: fmtPct(h.seen, h.total) });
  return h.inside.length ? t("{all}。条纹铺多少，就占那一块多少", { all }) : all;
}

/** Which one it is, in a block that isn't it: with how deep, when that is why it has none itself. */
function label(i: PluginHover["inside"][number], levels: number): string | undefined {
  if (!i.name) return undefined;
  const it = `${i.name} · ${fmtSize(i.size)}`; // (the name gives way where there is little room)
  return i.level > levels ? t("{it}（在第 {level} 层，现在显示 {levels} 层）", { it, level: i.level, levels }) : it;
}

/** What is lit is of a tree that has changed since: other numbers for all of it, or for some of that. */
function outdated(viewId: string): boolean {
  const { hint, info, frame } = get().views[viewId] ?? {};
  return !!hint && "nodes" in hint && (hint.generation !== info?.generation || hint.nodes.some((k) => frame?.rowOf(k) === -1));
}

/** `sk.view.hover` of a plugin's page. What is lit stays through a file change: an answer for the
 *  numbering before is drawn where that picture had it (components/visual/Host.vue), and while the
 *  same is looked for again in the tree numbered anew, it isn't taken back. */
export async function hoverForPlugin(ev: PluginAskEvent, name: string): Promise<void> {
  const h = ev.hover;
  if (!h?.view_id) return endHover();
  // of a new picture, by the program itself: only what is lit still, and for no longer than it would be
  const ok = may(h) && (!h.again || lit === h.view_id);
  if (ok && h.finding && lit === h.view_id && outdated(h.view_id)) return;
  const inside = h.inside.map((i) => ({ node: i.key, part: i.part, label: label(i, h.levels) }));
  const what: Hint = { generation: h.generation, nodes: h.nodes, inside, special: (h.special || undefined) as "free" | undefined, color: h.color || undefined, by: name, says: words(h, name) };
  if (!ok) endHover();
  else if (!lit || h.finding || !flickers(`${h.special} ${h.nodes} ${JSON.stringify(h.inside)}`)) light(h.view_id, what, h.again);
  if (!h.finding) await call("plugin.answer", { view: ev.view, request: ev.request, path: null, hovered: { lit: ok } }).catch(() => undefined);
}

// put away, closed, or another tab
subscribe((s) => {
  if (lit && (!pluginInSight(s) || focusedViewId(s) !== lit)) endHover();
});
