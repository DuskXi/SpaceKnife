// The open plugin (docs/plugins.md, section 2): one at a time, in the panel at the right of the
// window (components/plugins/PluginPanel.vue). The shell makes its view (window.sk.plugins), the
// backend tells what becomes of it (plugin.view).

import { t } from "@/lib/i18n";
import { onThemeChange, themeName } from "@/lib/theme";
import { marksOf, unread, works } from "@/lib/plugins";
import type { PluginAdvisory, PluginAskEvent, PluginInfo, PluginScanAsk, PluginStageAsk, PluginViewEvent } from "@/protocol/generated";
import { activate, call, dropPluginScan, openPluginScan, openSettingsTab, viewCall } from "@/state/actions";
import { noteUser, showForPlugin, turnToPlugin } from "@/state/pluginShow";
import { activeTab, focusedViewId, get, set, subscribe, toast } from "@/state/store";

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
  /** what the user is told of it (section 8.6) */
  advisories: PluginAdvisory[];
  /** a file it wants to save, asked about in the panel */
  save?: { request: number; name: string } | null;
  /** what it wants to do that the user is asked about first: a large scan, or things for the
   *  Delete basket. In a dialog, or in the panel until the user opens that */
  question?: { request: number; dialog: boolean; scan?: PluginScanAsk | null; stage?: PluginStageAsk | null } | null;
  /** it needs a key that is encrypted: the passphrase is asked for in the panel. A text: why the
   *  one typed didn't do */
  unlock?: boolean | string;
  /** the user turned one down: the next is asked about before a dialog opens */
  declined?: boolean;
}

/** A plugin that is on, with what the menus offer of it. */
export interface PluginCommands {
  id: string;
  name: string;
  commands: PluginInfo["commands"];
}

const patch = (p: Partial<OpenPlugin>): void => set((s) => (s.plugin ? { plugin: { ...s.plugin, ...p } } : {}));

/** Whether this window can show plugins with code. */
export const canShowPlugins = (): boolean => !!window.sk.plugins;

/** Opens a plugin's panel (or brings it back); the panel makes the view once it has a place. */
export function openPlugin(p: Pick<PluginInfo, "id" | "name" | "icon" | "source" | "advisories">): void {
  if (!canShowPlugins()) return;
  const now = get().plugin;
  if (now?.id === p.id && now.phase !== "ended") return patch({ hidden: false });
  turnToPlugin();
  // the shell closes the one that is open when it makes the next
  set({ plugin: { id: p.id, name: p.name, icon: p.icon, source: p.source.kind, view: "", phase: "opening", message: "", hidden: false, advisories: p.advisories } });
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
    // first of all: the page asks for the theme as soon as it is there
    await call("plugin.context", { theme: themeName(), view_id: focusedViewId() ?? null }).catch(() => undefined);
    const view = await window.sk.plugins!.open(p.id, place, background);
    // closed, or another one opened, meanwhile
    if (get().plugin?.id !== p.id || get().plugin?.phase === "ended") return window.sk.plugins!.close(view, false);
    patch({ view });
  } catch (err) {
    if (get().plugin?.id === p.id) {
      const why = String(err instanceof Error ? err.message : err);
      patch({ view: "", phase: "ended", message: ending(why) || why });
    }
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

export const reopenPlugin = (): void => patch({ view: "", phase: "opening", message: "", save: null, question: null, declined: false });
export const hidePlugin = (hidden: boolean): void => patch({ hidden });

/** How a view ended, for the panel; "" when it was closed. */
const ending = (how: string): string =>
  ({
    crashed: t("它出错停下了"),
    memory: t("它占用的内存超过 1 GB，已经停掉"),
    flood: t("它一下子发来太多数据，已经停掉"),
    hung: t("已经停掉"),
    failed: t("它的界面打不开"),
    exposed: t("这台电脑上的网页组件没能挡住插件自己联网，所以没有打开它。更新系统或 SpaceKnife 以后再试"),
  })[how] ?? "";

/** plugin.view: what the backend says about the views. */
export function onPluginView(ev: PluginViewEvent): void {
  if (ev.news === "show") return void openPluginById(ev.plugin).catch(() => undefined);
  const p = get().plugin;
  if (!p || p.id !== ev.plugin || (p.view && p.view !== ev.view)) return;
  if (ev.news === "ready" || ev.news === "answers") {
    patch({ phase: "ready", view: ev.view });
    const said = tellWhere(true);
    if (ev.news === "ready" && waiting?.plugin === p.id) {
      const { command } = waiting;
      waiting = null;
      void said.then(() => call("plugin.command", { view: ev.view, command })).catch(() => undefined);
    }
  }
  else if (ev.news === "silent") patch({ phase: "silent" });
  else if (ev.news === "key") {
    // the page can say this by itself: only while the keyboard is with it, and nothing is opened
    // over a question to the user
    if (document.hasFocus() || document.querySelector(".modal-back")) return;
    window.sk.plugins?.focus(false);
    if (ev.detail === "palette") set((s) => ({ paletteOpen: !s.paletteOpen })); // as Ctrl+K in the window
  } else if (ev.news === "ended") {
    if (!p.view && ev.detail === "closed") return; // an earlier view of it, while the next is made
    const message = ending(ev.detail);
    if (!message) return set({ plugin: null });
    patch({ view: "", phase: "ended", message, question: null, save: null });
    if (p.hidden) toast(t("插件「{name}」：{message}", { name: p.name, message }));
  }
}

// ------------------------------------------------------------------ commands

/** When the user last chose a plugin's command. */
let commanded = 0;
/** A command chosen for a plugin whose page is not up yet. */
let waiting: { plugin: string; command: string } | null = null;

/** Runs a plugin's command (menus, the palette): opens its panel, then tells its page. */
export async function runPluginCommand(id: string, command: string | null): Promise<void> {
  commanded = Date.now();
  turnToPlugin();
  const now = get().plugin;
  if (now?.id === id && now.view && now.phase === "ready") {
    hidePlugin(false);
    await tellWhere(true); // before the command: it is about what is selected now
    if (command) await call("plugin.command", { view: now.view, command });
    return;
  }
  waiting = command ? { plugin: id, command } : null;
  await openPluginById(id);
}

/** What the rest of the window says of the plugins, asked again when they change: which offer
 *  something for the menus, and whether there is something about one that the user has not read (an
 *  extension pack has no panel that could say it). */
export async function loadPluginCommands(): Promise<void> {
  const l = await call("plugin.list", {}).catch(() => null);
  if (!l) return;
  set({ pluginsToRead: l.plugins.some((p) => unread(p.advisories).length > 0) });
  if (!canShowPlugins()) return;
  // what became known of the open one meanwhile
  const open = l.plugins.find((p) => p.id === get().plugin?.id);
  if (open) patch({ advisories: open.advisories });
  const on = l.enabled ? l.plugins.filter((p) => p.code && works(p) && p.commands.length) : [];
  set({ pluginCommands: on.map((p) => ({ id: p.id, name: p.name, commands: p.commands })) });
}

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err));
/** The user has read what the panel says of its plugin; or they rather switch it off. */
export async function pluginSeen(): Promise<void> {
  const p = get().plugin;
  if (p) await call("plugin.seen", { id: p.id, marks: marksOf(p.advisories) }).catch(failed);
}
export async function switchOffPlugin(): Promise<void> {
  const p = get().plugin;
  if (p) await call("plugin.enable", { id: p.id, enabled: false }).catch(failed);
}

// ------------------------------------------------------------------ where the user is

let told = "";
/** Tells the backend which view the user looks at, for the open plugin (it hears what it may). */
async function tellWhere(always = false, touched = false): Promise<void> {
  const s = get();
  const p = s.plugin;
  if (!p?.view || p.phase === "ended") return void (told = "");
  const view = focusedViewId(s) ?? null;
  const v = view ? s.views[view] : undefined;
  const theme = themeName();
  const now = JSON.stringify([p.view, theme, view, v?.state.zoom_node, v?.state.selected, v?.filter?.text]);
  if (now === told && !always) return;
  told = now;
  await call("plugin.context", { theme, view_id: view, touched }).catch(() => undefined);
}
let queued: ReturnType<typeof setTimeout> | null = null;
subscribe(() => {
  if (queued || !get().plugin?.view) return;
  queued = setTimeout(() => ((queued = null), void tellWhere()), 150);
});
onThemeChange(() => void tellWhere());

/** What the user does themselves in the window, but for the plugin's column and what asks them
 *  something. A scan that a plugin opened is theirs from the first thing they do in its tab: that
 *  it is on the screen is not enough, the plugin may have put it there. */
export function userActs(e: Event): void {
  if (noteUser(e)) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  if (e.type !== "pointerdown" && e.type !== "wheel" && e.type !== "keydown") return;
  const at = e.target instanceof Element ? e.target : null;
  if (!e.isTrusted || !at?.closest(".app-main, .toolbar") || at.closest(".plugin-column")) return;
  const tab = activeTab();
  if (!tab.plugin || tab.mine) return;
  set((s) => ({ tabs: s.tabs.map((x) => (x.id === tab.id ? { ...x, mine: true } : x)) }));
  void tellWhere(true, true);
}

// ------------------------------------------------------------------ what a page asks of the window

export async function onPluginAsk(ev: PluginAskEvent): Promise<void> {
  const p = get().plugin;
  // both also after its panel was closed: a scan that runs has a tab
  if (ev.what === "untab") return dropPluginScan(ev.scan_id);
  if (ev.what === "tab") return openPluginScan(ev.scan_id, ev.name || ev.plugin, ev.front);
  if (!p || p.id !== ev.plugin) return;
  // what takes the user somewhere waits for them to be there: not over a question, not while typing
  // (the keyboard is with the plugin, or they just chose a command of its)
  const asking = !!document.querySelector(".modal-back");
  const busy = asking || (document.hasFocus() && Date.now() - commanded > 10_000);
  switch (ev.what) {
    case "toast":
      return toast(t("插件「{name}」：{message}", { name: p.name, message: ev.name }));
    case "fill":
      if (busy) return toast(t("插件「{name}」要你在设置里填一项", { name: p.name }));
      set({ pluginFill: { plugin: ev.plugin, field: ev.name } });
      return openSettingsTab("plugins");
    case "unlock":
      return patch({ unlock: true });
    case "scan":
    case "stage": {
      // a dialog, unless the user said no a moment ago, or is typing or being asked something
      // else: then the panel says it, and they open the dialog
      const typing = document.hasFocus() && !!document.activeElement?.matches("input, textarea");
      const dialog = !(ev.scan ?? ev.stage)!.quiet && !p.hidden && !asking && !typing;
      if (p.hidden) toast(t("插件「{name}」有事要问你，打开它的面板看看", { name: p.name }));
      return patch({ question: { request: ev.request, dialog, scan: ev.scan, stage: ev.stage } });
    }
    case "gone":
      if (p.question?.request === ev.request) patch({ question: null });
      return;
    case "show":
      return showForPlugin(ev, p);
    case "save":
      // the first time at once: they asked the plugin for it. Once one was turned down the next is
      // asked about in the panel: behind a file dialog nothing of the window can be used, not even
      // what closes the plugin
      if (p.declined || p.hidden || asking) return patch({ save: { request: ev.request, name: ev.name } });
      return savePluginFile(ev.request, ev.name);
    case "reveal":
      if (busy) return;
      return revealPath(ev.scan_id, ev.path);
  }
}

/** The passphrase the keys are encrypted with; null: the user doesn't want to use them now. */
export async function unlockKeys(passphrase: string | null): Promise<void> {
  try {
    await call("plugin.unlock", { passphrase });
    patch({ unlock: false });
  } catch (err) {
    patch({ unlock: err instanceof Error ? err.message : String(err) });
  }
}

export const lookAtQuestion = (): void => patch({ question: { ...get().plugin!.question!, dialog: true } });
/** The user's answer to what the open plugin wants to do; `remember`: of a scan, for good. */
export async function answerPlugin(allow: boolean, remember = false): Promise<void> {
  const p = get().plugin;
  if (!p?.question) return;
  patch({ question: null });
  // back to where they were, unless a scan's tab comes up
  if (!p.hidden && !(allow && p.question.scan)) window.sk.plugins?.focus(true);
  await call("plugin.answer", { view: p.view, request: p.question.request, path: null, may: { allow, remember } }).catch(() => undefined);
}

/** Where the open plugin may write its file: the user chooses, or (`name` null) doesn't want to. */
export async function savePluginFile(request: number, name: string | null): Promise<void> {
  const view = get().plugin?.view;
  if (!view) return;
  patch({ save: null });
  const ending = /\.(\w+)$/.exec(name ?? "")?.[1] ?? "txt";
  const title = t("插件「{name}」要保存文件", { name: get().plugin!.name });
  const path = name && (await window.sk.dialog.saveFile({ title, defaultName: name, filters: [{ name: ending.toUpperCase(), extensions: [ending] }] }).catch(() => null));
  if (!path && get().plugin?.view === view) patch({ declined: true });
  await call("plugin.answer", { view, request, path: path || null }).catch(() => undefined);
}

/** Shows a path of a scan in its tab: selected, zoomed out to where it can be seen. */
async function revealPath(scanId: string, path: string): Promise<void> {
  const s = get();
  const tab = s.tabs.find((x) => x.kind === "scan" && x.scanId === scanId);
  const view = tab?.viewIds[tab.focusedPane] ?? tab?.viewIds[0];
  const node = (await call("tree.find", { scan_id: scanId, path }).catch(() => null))?.node?.id;
  if (!tab || !view || node == null) return toast(t("这次扫描没有打开，没法定位"));
  activate(tab.id);
  await viewCall(view, "view.reveal", { key: node });
}
