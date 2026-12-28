// What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
// section 5.6). The backend found the blocks; whether it is the moment for it is seen here. It is
// a light on what is there: nothing is changed, and whatever the user does in the window ends it.

import type { PluginAskEvent, PluginHover } from "@/protocol/generated";
import { call } from "@/state/actions";
import { lightUp } from "@/state/marks";
import { pluginInSight } from "@/state/plugins";
import { activeTab, focusedViewId, get, type Hint, subscribe } from "@/state/store";
import { Kind } from "@/visual/frame";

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
  if (lit) lightUp(lit, null);
  lit = "";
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
  if (s.views[h.view_id]?.info?.generation !== h.generation && !h.class_id) return false;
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

/** `sk.view.hover` of a plugin's page. */
export async function hoverForPlugin(ev: PluginAskEvent, name: string): Promise<void> {
  const h = ev.hover;
  if (!h?.view_id) return endHover();
  const ok = may(h);
  const more = { color: h.color || undefined, by: name };
  const what: Hint = h.class_id ? { cls: h.class_id, node: 0, ...more } : { generation: h.generation, nodes: h.nodes, inside: h.inside, ...more };
  if (!ok) endHover();
  else if (!lit || !flickers(JSON.stringify([h.class_id, h.nodes, h.inside]))) {
    if (lit !== h.view_id) endHover();
    lit = h.view_id;
    lightUp(lit, what);
    clearTimeout(timer);
    timer = setTimeout(endHover, LASTS_MS);
  }
  const blocks = ok && h.class_id ? countOf(h.view_id, h.class_id) : 0;
  await call("plugin.answer", { view: ev.view, request: ev.request, path: null, hovered: { lit: ok, blocks } }).catch(() => undefined);
}

// put away, closed, or another tab
subscribe((s) => {
  if (lit && (!pluginInSight(s) || focusedViewId(s) !== lit)) endHover();
});

/** How many blocks of the picture are of a class. */
export function countOf(viewId: string, cls: string): number {
  const s = get();
  const f = s.views[viewId]?.frame;
  const at = s.vocab?.classes.findIndex((c) => c.id === cls) ?? -1;
  if (!f || at < 0) return 0;
  let n = 0;
  for (let i = 0; i < f.count; i++) if (f.cls[i] === at && f.kind[i] !== Kind.FOLDER) n++;
  return n;
}
