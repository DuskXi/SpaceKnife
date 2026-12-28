// The open plugin (docs/plugins.md, section 2): one at a time, in the panel at the right of the
// window (components/plugins/PluginPanel.vue). The shell makes its view (window.sk.plugins), the
// backend tells what becomes of it (plugin.view).

import { t } from "@/lib/i18n";
import type { PluginInfo, PluginViewEvent } from "@/protocol/generated";
import { call } from "@/state/actions";
import { get, set, toast } from "@/state/store";

export interface OpenPlugin {
  id: string;
  name: string;
  icon: string;
  source: PluginInfo["source"]["kind"];
  /** the shell's view; "" while it is made, and once it is gone */
  view: string;
  /** opening: no page yet; silent: it doesn't answer; ended: `message` says how */
  phase: "opening" | "ready" | "silent" | "ended";
  message: string;
  /** the details have the column; the plugin goes on */
  hidden: boolean;
}

const patch = (p: Partial<OpenPlugin>): void => set((s) => (s.plugin ? { plugin: { ...s.plugin, ...p } } : {}));

/** Whether this window can show plugins with code. */
export const canShowPlugins = (): boolean => !!window.sk.plugins;

/** Opens a plugin's panel (or brings it back); the panel makes the view once it has a place. */
export function openPlugin(p: Pick<PluginInfo, "id" | "name" | "icon" | "source">): void {
  if (!canShowPlugins()) return;
  const now = get().plugin;
  if (now?.id === p.id && now.phase !== "ended") return patch({ hidden: false });
  // the shell closes the one that is open when it makes the next
  set({ plugin: { id: p.id, name: p.name, icon: p.icon, source: p.source.kind, view: "", phase: "opening", message: "", hidden: false } });
}

export async function openPluginById(id: string): Promise<void> {
  const p = (await call("plugin.list", {})).plugins.find((x) => x.id === id);
  if (p?.code) openPlugin(p);
}

/** The panel has a place for the view: make it. */
let making: OpenPlugin["id"] | null = null;
export async function makeView(place: { x: number; y: number; width: number; height: number }, background: string): Promise<void> {
  const p = get().plugin;
  if (!p || p.view || p.phase !== "opening" || making === p.id) return;
  making = p.id; // once: the panel asks again whenever something in the window moves
  try {
    const view = await window.sk.plugins!.open(p.id, place, background);
    // closed, or another one opened, meanwhile
    if (get().plugin?.id !== p.id || get().plugin?.phase === "ended") return window.sk.plugins!.close(view, false);
    patch({ view });
  } catch (err) {
    if (get().plugin?.id === p.id) patch({ view: "", phase: "ended", message: String(err instanceof Error ? err.message : err) });
  } finally {
    if (making === p.id) making = null;
  }
}

export function closePlugin(hung = false): void {
  const p = get().plugin;
  if (!p) return;
  if (p.view) window.sk.plugins?.close(p.view, hung);
  set({ plugin: null });
}

export const reopenPlugin = (): void => patch({ view: "", phase: "opening", message: "" });
export const hidePlugin = (hidden: boolean): void => patch({ hidden });

/** How a view ended, for the panel; "" when it was closed. */
const ending = (how: string): string =>
  ({
    crashed: t("它出错停下了"),
    memory: t("它占用的内存超过 1 GB，已经停掉"),
    flood: t("它一下子发来太多数据，已经停掉"),
    hung: t("已经停掉"),
    failed: t("它的界面打不开"),
  })[how] ?? "";

/** plugin.view: what the backend says about the views. */
export function onPluginView(ev: PluginViewEvent): void {
  if (ev.news === "show") return void openPluginById(ev.plugin).catch(() => undefined);
  const p = get().plugin;
  if (!p || p.id !== ev.plugin || (p.view && p.view !== ev.view)) return;
  if (ev.news === "ready" || ev.news === "answers") patch({ phase: "ready" });
  else if (ev.news === "silent") patch({ phase: "silent" });
  else if (ev.news === "key") {
    window.sk.plugins?.focus(false);
    if (ev.detail === "palette") set((s) => ({ paletteOpen: !s.paletteOpen })); // as Ctrl+K in the window
  } else if (ev.news === "ended") {
    if (!p.view && ev.detail === "closed") return; // an earlier view of it, while the next is made
    const message = ending(ev.detail);
    if (!message) return set({ plugin: null });
    patch({ view: "", phase: "ended", message });
    if (p.hidden) toast(t("插件「{name}」：{message}", { name: p.name, message }));
  }
}
