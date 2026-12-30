// The open plugin (docs/plugins.md, sections 2 and 5.3): one at a time, in a column beside the
// picture, a strip below it or a tab (components/plugins/PluginPanel.vue). The shell makes its view
// (window.sk.plugins), the backend tells what becomes of it (plugin.view).

import { t } from "@/lib/i18n";
import { onThemeChange, themeName } from "@/lib/theme";
import { INSPECTOR_DEFAULT } from "@/lib/inspectorWidth";
import { marksOf, unread, works } from "@/lib/plugins";
import type { PluginAdvisory, PluginAskEvent, PluginBusy, PluginInfo, PluginScanAsk, PluginStageAsk, PluginViewEvent } from "@/protocol/generated";
import { activate, call, dropPluginScan, dropTab, openPluginScan, openSettingsTab, viewCall } from "@/state/actions";
import { hoverForPlugin, noteForHover } from "@/state/pluginHover";
import { holdOff, keysAfterQuestion, keysBack, noteUser, pageGone, showForPlugin, takeKeys, turnToPlugin } from "@/state/pluginShow";
import { noteForWarm, warmWhenQuiet } from "@/state/pluginWarm";
import { activeTab, type AppState, focusedViewId, get, newTabId, set, subscribe, type Tab, toast } from "@/state/store";

export type Where = PluginInfo["opens"][number];
type Known = Pick<PluginInfo, "id" | "name" | "icon" | "source" | "advisories" | "opens" | "width" | "height"> & { waits?: boolean; following?: string };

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
  /** the word that `message` is for (`crashed` …), to say it again in another language */
  how?: string;
  /** its page isn't to be seen yet: the program shows in its place what goes on (section 5.7) */
  loading?: boolean;
  /** the page itself says when there is something to see */
  waits?: boolean;
  /** it runs what its author built last, which nobody has looked at (section 8.9) */
  developing?: boolean;
  /** the first thing that went wrong in the page */
  trouble?: string;
  /** what the page says it is at */
  busy?: PluginBusy | null;
  /** since when it is */
  busySince?: number;
  /** a line at the foot of the panel is kept for that, so that the page never moves for it */
  foot?: boolean;
  /** where its page can be, and is */
  opens: Where[];
  at: Where;
  /** of its column, and of its strip at the bottom; as the user has them */
  width: number;
  height: number;
  /** beside the picture: put away; the plugin goes on */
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

/** A plugin that is on, with what the window offers of it. */
export interface PluginOffer {
  id: string;
  name: string;
  description: string;
  icon: string;
  source: PluginInfo["source"]["kind"];
  commands: PluginInfo["commands"];
  /** where the user wants to see it */
  places: PluginInfo["places"];
  /** the user can point it to things (state/quote.ts) */
  quotes: boolean;
}
/** What goes on with a plugin's view once its page is up. */
/** `pointed`: the user pointed to something in the picture, and their hand is there still. */
export type Then = ((view: string) => Promise<unknown>) & { pointed?: true };
export interface PluginSwitch {
  from: string;
  to: Known;
  then: Then | null;
}

const patch = (p: Partial<OpenPlugin>): void => set((s) => (s.plugin ? { plugin: { ...s.plugin, ...p } } : {}));

/** Whether this window can show plugins with code. */
export const canShowPlugins = (): boolean => !!window.sk.plugins;

// ------------------------------------------------------------------ beside the picture, or in a tab

/** Where the user had each plugin's page last, and how large. */
interface Kept {
  at?: Where;
  width?: number;
  height?: number;
}
const WHERE_KEY = "sk.pluginAt";
function allKept(): Record<string, Kept> {
  try {
    return (JSON.parse(localStorage.getItem(WHERE_KEY) ?? "{}") ?? {}) as Record<string, Kept>;
  } catch {
    return {};
  }
}
function kept(id: string): Kept {
  const k = allKept()[id];
  return k && typeof k === "object" ? k : {};
}
function keep(id: string, what: Kept): void {
  try {
    localStorage.setItem(WHERE_KEY, JSON.stringify({ ...allKept(), [id]: { ...kept(id), ...what } }));
  } catch {
    /* storage unavailable: until the window closes */
  }
}

export const PLUGIN_WIDTH = INSPECTOR_DEFAULT;
export const PLUGIN_HEIGHT = 280;
/** What the plugin would like, or the usual. */
const sizes = new Map<string, { width: number; height: number }>();
export const usualSize = (id: string): { width: number; height: number } => sizes.get(id) ?? { width: PLUGIN_WIDTH, height: PLUGIN_HEIGHT };
export function resizePlugin(size: { width?: number; height?: number }, remember: boolean): void {
  const p = get().plugin;
  if (!p) return;
  patch(size);
  if (remember) keep(p.id, size);
}

/** The tab the user was in last that isn't the plugin's own: what they look at while they are in that. */
let beside = "";
const pluginTab = (s: AppState = get()): Tab | undefined => s.tabs.find((x) => x.kind === "plugin");
/** The view the user works with: in the plugin's tab, that of the tab they came from. */
const viewBeside = (s: AppState = get()): string | null =>
  activeTab(s).kind !== "plugin" ? focusedViewId(s) : s.tabs.some((x) => x.id === beside) ? focusedViewId({ ...s, active: beside }) : null;

/** Whether the open plugin's page is on the screen. */
export const pluginInSight = (s: AppState = get()): boolean => !!s.plugin && (s.plugin.at === "tab" ? activeTab(s).kind === "plugin" : !s.plugin.hidden);

function showInTab(name: string): void {
  const there = pluginTab();
  if (there) return activate(there.id);
  const tab: Tab = { id: newTabId(), kind: "plugin", viewIds: [], focusedPane: 0, title: name };
  set((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}
function dropPluginTab(): void {
  holdOff();
  const tab = pluginTab();
  if (tab) dropTab(tab.id, beside);
}

/** Its page to where the user sees it. */
function bringBack(): void {
  const p = get().plugin;
  if (p?.at === "tab") showInTab(p.name);
  else patch({ hidden: false });
}

/** Where and how large it is now is what the user wants. */
export function rememberPlugin(): void {
  const p = get().plugin;
  if (p) keep(p.id, { at: p.at, width: p.width, height: p.height });
}

/** The place beside the picture it had last, for when it comes out of its tab. */
let besideAt: Where | null = null;
/** To another place; the page goes on as it is. `remember`: the user wants it there. */
export function movePlugin(at: Where, remember = true): void {
  const p = get().plugin;
  if (!p || p.at === at || !p.opens.includes(at)) return;
  if (remember) keep(p.id, { at });
  if (p.at !== "tab") besideAt = p.at;
  holdOff();
  patch({ at, hidden: false });
  if (at === "tab") showInTab(p.name);
  else dropPluginTab();
}

/** Out of its tab to beside the picture, where it can be there. */
export function putBeside(): boolean {
  const { opens } = get().plugin!;
  const at = besideAt && opens.includes(besideAt) ? besideAt : opens.find((o) => o !== "tab");
  if (at) movePlugin(at, false);
  return !!at;
}

/** Opens a plugin's page (or brings it back); the panel makes the view once it has a place. */
export function openPlugin(p: Known): void {
  if (!canShowPlugins()) return;
  const now = get().plugin;
  if (now?.id === p.id && now.phase !== "ended") return bringBack();
  if (waiting?.plugin !== p.id || !waiting.then.pointed) turnToPlugin();
  if (get().pluginNew === p.id) set({ pluginNew: "" });
  const last = kept(p.id);
  const at = last.at && p.opens.includes(last.at) ? last.at : (p.opens[0] ?? "right");
  sizes.set(p.id, { width: p.width || PLUGIN_WIDTH, height: p.height || PLUGIN_HEIGHT });
  const { width, height } = { ...usualSize(p.id), ...last };
  besideAt = null;
  if (now?.at === "tab" && (at !== "tab" || now.id !== p.id)) dropPluginTab();
  // the shell closes the one that is open when it makes the next
  set({ plugin: { id: p.id, name: p.name, icon: p.icon, source: p.source.kind, opens: p.opens, at, width, height, view: "", phase: "opening", message: "", hidden: false, advisories: p.advisories, loading: true, waits: !!p.waits, developing: !!p.following, busy: null } });
  if (at === "tab") showInTab(p.name);
}

/** Opens one that the user chose. Only one runs at a time: is the open one at work, they are asked. */
export async function choosePlugin(p: Known, then: Then | null = null, all?: PluginInfo[]): Promise<void> {
  const now = get().plugin;
  if (now && now.id !== p.id && now.view && now.phase !== "ended") {
    const list = all ?? (await call("plugin.list", {})).plugins;
    const atWork = !!now.question || !!list.find((x) => x.id === now.id)?.busy;
    if (atWork && get().plugin?.id === now.id) return set({ pluginSwitch: { from: now.name, to: p, then } });
  }
  waiting = then && { plugin: p.id, then };
  openPlugin(p);
}
/** The user's answer to that. */
export function switchPlugin(yes: boolean): void {
  const w = get().pluginSwitch;
  set({ pluginSwitch: null });
  if (!w || !yes) return;
  waiting = w.then && { plugin: w.to.id, then: w.then };
  openPlugin(w.to);
}

export async function openPluginById(id: string, then: Then | null = null): Promise<void> {
  const { plugins } = await call("plugin.list", {});
  const p = plugins.find((x) => x.id === id);
  if (p?.code) await choosePlugin(p, then, plugins);
}

/** A page is drawn by then, or shown all the same. */
const DRAWN_WITHIN_MS = 2000;

/** The panel has a place for the view: make it. */
let making: OpenPlugin["id"] | null = null;
export async function makeView(place: { x: number; y: number; width: number; height: number }, background: string): Promise<void> {
  const p = get().plugin;
  if (!p || p.view || p.phase !== "opening" || making === p.id) return;
  making = p.id; // once: the panel asks again whenever something in the window moves
  try {
    // first of all: the page asks for the theme as soon as it is there
    await call("plugin.context", { theme: themeName(), view_id: viewBeside() }).catch(() => undefined);
    const view = await window.sk.plugins!.open(p.id, place, background);
    // closed, or another one opened, meanwhile
    if (get().plugin?.id !== p.id || get().plugin?.phase === "ended") return window.sk.plugins!.close(view, false);
    patch({ view });
  } catch (err) {
    if (get().plugin?.id === p.id) {
      const why = String(err instanceof Error ? err.message : err);
      patch({ view: "", phase: "ended", message: ending(why) || why, how: why, loading: false, busy: null });
    }
  } finally {
    if (making === p.id) making = null;
  }
}

export function closePlugin(hung = false): void {
  const p = get().plugin;
  if (!p) return;
  if (p.view) window.sk.plugins?.close(p.view, hung);
  keysBack();
  set({ plugin: null });
  dropPluginTab();
}

export const reopenPlugin = (): void => patch({ view: "", phase: "opening", message: "", how: "", save: null, question: null, declined: false, loading: true, busy: null, trouble: undefined });

/** A place below the page for what it says it is at; or no more. */
export function keepFoot(foot = true): void {
  if (!!get().plugin?.foot !== foot) patch({ foot });
}

/** The page as it is, though it hasn't said that it is ready. */
export const showAnyway = (): void => patch({ loading: false });
/** The user wants it to stop what it says it is at. */
export function stopWork(): void {
  const view = get().plugin?.view;
  if (view) void call("plugin.command", { view, command: "", stop: true }).catch(() => undefined);
}
export function hidePlugin(hidden: boolean): void {
  if (hidden) holdOff();
  patch({ hidden });
}

/** How a view ended, for the panel; "" when it was closed. */
const ending = (how: string): string =>
  ({
    crashed: t("它出错停下了"),
    memory: t("它占用的内存超过 1 GB，已经停掉"),
    flood: t("它收发的数据太多，已经停掉"),
    hung: t("已经停掉"),
    failed: t("它的界面打不开"),
    refused: t("不再跟着文件夹了：plugin.toml 里除了版本和说明，还有别的变了，要重新安装一次。再打开就是原来装好的那一份"),
    exposed: t("这台电脑上的网页组件没能挡住插件自己联网，所以没有打开它。更新系统或 SpaceKnife 以后再试"),
  })[how] ?? "";

function stepTab(step: 1 | -1): void {
  holdOff();
  const s = get();
  const at = s.tabs.findIndex((x) => x.id === s.active);
  activate(s.tabs[(at + step + s.tabs.length) % s.tabs.length]!.id);
}

/** plugin.view: what the backend says about the views. */
export function onPluginView(ev: PluginViewEvent): void {
  if (ev.news === "show") return void openPluginById(ev.plugin).catch(() => undefined);
  const p = get().plugin;
  if (!p || p.id !== ev.plugin || (p.view && p.view !== ev.view)) return;
  if (ev.news === "busy") {
    patch({ busy: ev.busy ?? null, busySince: ev.busy ? ((p.busy && p.busySince) ?? Date.now()) : undefined });
    if (ev.busy?.bar && p.loading) keepFoot(); // before the page is there to be moved
    return;
  }
  if (ev.news === "looks") return set({ looking: ev.looks.length ? { view: ev.view, name: p.name, places: ev.looks } : null });
  if (ev.news === "trouble") return patch({ trouble: ev.detail });
  if (ev.news === "drawn" || ev.news === "up") {
    if (ev.news === "up" || !p.waits) patch({ loading: false });
    return;
  }
  if (ev.news === "ready" || ev.news === "answers") {
    patch({ phase: "ready", view: ev.view });
    // (a page that never gets to draw is shown as it is)
    if (ev.news === "ready" && p.loading && !p.waits) setTimeout(() => get().plugin?.view === ev.view && patch({ loading: false }), DRAWN_WITHIN_MS);
    const said = tellWhere(true);
    if (ev.news === "ready" && waiting?.plugin === p.id) {
      const { then } = waiting;
      waiting = null;
      void said.then(() => then(ev.view)).catch(() => undefined);
    }
  }
  else if (ev.news === "silent") patch({ phase: "silent" });
  else if (ev.news === "key") {
    // the page can say this by itself: only while the keyboard is with it, and nothing is opened
    // over a question to the user
    if (document.hasFocus() || document.querySelector(".modal-back")) return;
    takeKeys();
    // out of the page by key: on from its title bar
    if (ev.detail === "leave") document.querySelector<HTMLElement>(".plugin-panel .inspector-tools button")?.focus();
    if (ev.detail === "palette") set((s) => ({ paletteOpen: !s.paletteOpen })); // as Ctrl+K in the window
    // its own tab's keys: made up by the page they do nothing but leave that
    else if (ev.detail === "close" && p.at === "tab" && pluginInSight()) closePlugin();
    else if ((ev.detail === "next" || ev.detail === "previous") && p.at === "tab" && pluginInSight()) stepTab(ev.detail === "next" ? 1 : -1);
  } else if (ev.news === "ended") {
    if (!p.view && ev.detail === "closed") return; // an earlier view of it, while the next is made
    pageGone();
    keysBack();
    // its author has built it anew: the same place, and nothing of the page before stays open. The
    // window isn't brought to the front
    if (ev.detail === "changed") return reopenPlugin();
    const message = ending(ev.detail);
    if (!message) {
      set({ plugin: null });
      return dropPluginTab();
    }
    patch({ view: "", phase: "ended", message, how: ev.detail, question: null, save: null, loading: false, busy: null });
    if (!pluginInSight()) toast(t("插件「{name}」：{message}", { name: p.name, message }));
  }
}

// ------------------------------------------------------------------ commands

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err));

/** When the user last chose a plugin's command. */
let commanded = 0;
/** What was chosen for a plugin whose page is not up yet. */
let waiting: { plugin: string; then: Then } | null = null;

/** Runs a plugin's command (menus, the palette, its buttons): opens its page, then tells it. */
export async function runPluginCommand(id: string, command: string | null): Promise<void> {
  commanded = Date.now();
  turnToPlugin();
  await whenOpen(id, command ? (view) => call("plugin.command", { view, command }) : null);
}

/** Opens a plugin's page, when it isn't open, and goes on with it then. */
export async function whenOpen(id: string, then: Then | null): Promise<void> {
  const now = get().plugin;
  if (now?.id !== id || !now.view || now.phase !== "ready") return openPluginById(id, then);
  bringBack();
  await tellWhere(true); // before a command: it is about what is selected now
  await then?.(now.view);
}

/** The same from a button: what went wrong is said. */
export const chooseCommand = (id: string, command: string): void => void runPluginCommand(id, command || null).catch(failed);

/** Its icon in the title bar: opens it, and puts the panel away when it is there already. */
export async function launchPlugin(id: string): Promise<void> {
  const p = get().plugin;
  if (p?.id === id && p.phase !== "ended" && pluginInSight()) return p.at === "tab" ? undefined : hidePlugin(true);
  await runPluginCommand(id, null);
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
  // (its name says whether it is being written: docs/plugins.md, section 8.9)
  if (open) {
    const { name } = open;
    patch({ advisories: open.advisories, name, developing: !!open.following });
    if (get().tabs.some((x) => x.kind === "plugin" && x.title !== name)) set((s) => ({ tabs: s.tabs.map((x) => (x.kind === "plugin" ? { ...x, title: name } : x)) }));
    if (get().looking && get().looking!.name !== name) set((s) => ({ looking: { ...s.looking!, name } }));
  }
  const on = l.enabled ? l.plugins.filter((p) => p.code && works(p)) : [];
  set({
    pluginOffers: on.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      icon: p.icon,
      source: p.source.kind,
      commands: p.commands,
      places: p.places.filter((x) => x.shown),
      quotes: p.quotes && p.permissions.some((x) => x.name === "scan.read" && x.allowed),
    })),
  });
  if (on.length) warmWhenQuiet();
}

/** The interface language is another one now: what was said of the plugins, once more in that. */
export function sayPluginsAgain(): void {
  const message = ending(get().plugin?.how ?? "");
  if (message) patch({ message });
  void loadPluginCommands();
}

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
/** One after the other: of two on their way together the backend may handle the later one first, and the
 *  plugin would go by the one before until something changes again. */
let telling: Promise<unknown> = Promise.resolve();
/** Tells the backend which view the user looks at, for the open plugin (it hears what it may). */
async function tellWhere(always = false, touched = false): Promise<void> {
  const s = get();
  const p = s.plugin;
  if (!p?.view || p.phase === "ended") return void (told = "");
  const view = viewBeside(s);
  const v = view ? s.views[view] : undefined;
  const theme = themeName();
  const now = JSON.stringify([p.view, theme, view, v?.state.zoom_node, v?.state.selected, v?.filter?.text]);
  if (now === told && !always) return;
  told = now;
  telling = telling.then(() => call("plugin.context", { theme, view_id: view, touched }).catch(() => undefined));
  await telling;
}
let queued: ReturnType<typeof setTimeout> | null = null;
subscribe((s) => {
  const now = activeTab(s);
  if (now.kind !== "plugin") beside = now.id;
  if (queued || !get().plugin?.view) return;
  queued = setTimeout(() => ((queued = null), void tellWhere()), 150);
});
onThemeChange(() => void tellWhere());

/** What the user does themselves in the window, but for the plugin's column and what asks them
 *  something. A scan that a plugin opened is theirs from the first thing they do in its tab: that
 *  it is on the screen is not enough, the plugin may have put it there. */
export function userActs(e: Event): void {
  noteForWarm();
  noteForHover(e);
  if (noteUser(e)) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  if (e.type !== "pointerdown" && e.type !== "wheel" && e.type !== "keydown") return;
  const at = e.target instanceof Element ? e.target : null;
  if (get().scanDone && at?.closest(".panes")) set({ scanDone: null }); // they went on with the picture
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
      const away = !pluginInSight();
      const dialog = !(ev.scan ?? ev.stage)!.quiet && !away && !asking && !typing;
      if (away) toast(t("插件「{name}」有事要问你，打开它的面板看看", { name: p.name }));
      return patch({ question: { request: ev.request, dialog, scan: ev.scan, stage: ev.stage } });
    }
    case "gone":
      if (p.question?.request === ev.request) patch({ question: null });
      return;
    case "hover":
      return hoverForPlugin(ev, p.name);
    case "show":
      await showForPlugin(ev, { name: p.name, view: p.view, hidden: !pluginInSight() });
      // the answer said where the user is, past what is remembered here
      told = "";
      return tellWhere();
    case "save":
      // the first time at once: they asked the plugin for it. Once one was turned down the next is
      // asked about in the panel: behind a file dialog nothing of the window can be used, not even
      // what closes the plugin
      if (p.declined || !pluginInSight() || asking) return patch({ save: { request: ev.request, name: ev.name } });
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
  if (pluginInSight() && !(allow && p.question.scan)) void keysAfterQuestion();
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

// gone, or another one: it looks at nothing any more
subscribe((s) => {
  if (s.looking && s.plugin?.view !== s.looking.view) set({ looking: null });
});
