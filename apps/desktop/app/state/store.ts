// Application state (Pinia). Backend data arrives through state/actions.ts; components read here.
//
// The state keeps the Electron renderer's zustand semantics, so state/*.ts stays as it was:
// - get() returns the current state: a plain object, replaced (never mutated) by every set();
// - set(patch | (s) => patch) merges the patch shallowly, like zustand's setState;
// - components read through useApp(pick), a computed over the Pinia store (useAppStore), whose
//   top-level fields are shallow refs: a field is reactive when it is replaced, its contents are not
//   proxied (frames hold large typed arrays), so update immutably as before.
// Never assign to the Pinia store's fields directly: set() keeps the plain state and the store in step.

import { defineStore } from "pinia";
import { computed, type ComputedRef, type ShallowRef, shallowRef } from "vue";

import { pinia } from "./pinia";

import type { ThemeName } from "@design/tokens";

import type {
  BasketState,
  CompareInfo,
  CompareProgressEvent,
  CompareSourcesResult,
  FilterInfo,
  FilterParse,
  FilterVocab,
  FrameInfo,
  LogRecordEvent,
  MachineDisks,
  OpProgressEvent,
  PathCheckResult,
  ScanStatus,
  SettingsState,
  SnapshotInfo,
  UpdateStatus,
  ViewState,
  VisualInfo,
  VolumeInfo,
} from "@/protocol/generated";
import type { VisualFrame } from "@/visual/types";
import type { ClassLevel, ClassTree } from "@/lib/classTree";
import type { FilterSyntax } from "@/lib/filterSyntax";
import { getLang, type Lang, t } from "@/lib/i18n";
import type { OpenPlugin, PluginOffer, PluginSwitch } from "@/state/plugins";
import type { Quote } from "@/state/quote";
import type { Looked, Looking } from "@/state/pluginLook";
import { storedInspectorWidth } from "@/lib/inspectorWidth";
import { onThemeChange, themeName } from "@/lib/theme";
import type { InstallStep } from "@/shared/install";

/** plugin: the page of the open one (state/plugins.ts), at most one */
export type TabKind = "start" | "scan" | "settings" | "help" | "machine" | "plugin";

export interface Tab {
  id: string;
  kind: TabKind;
  scanId?: string;
  /** primary view; a second one exists while split (W8) */
  viewIds: string[];
  focusedPane: number;
  title: string;
  /** the plugin that opened it, by its name (docs/plugins.md, section 5.1) */
  plugin?: string;
  /** the user did something in it: it is theirs, the plugin can't close it any more */
  mine?: boolean;
  /** compare mode (W6): the tab shows a change tree instead of its scan */
  compare?: TabCompare;
}

/** A tab's comparison: the one shown (viewId) and, while switching ends, the one being computed. */
export interface TabCompare {
  /** snapshot file or "now" */
  base: string;
  target: string;
  /** the comparison being computed or shown */
  compareId: string | null;
  phase: CompareProgressEvent["phase"];
  progress: number | null;
  message: string;
  /** the comparison on screen and its view (kept while a new one computes, UI-W6-41) */
  shownId: string | null;
  viewId: string | null;
  info: CompareInfo | null;
  sources: CompareSourcesResult | null;
}

export interface ViewData {
  state: ViewState;
  info: FrameInfo | null;
  /** the latest frame, of whatever layout its visualization draws */
  frame: VisualFrame | null;
  filter: FilterInfo | null;
  parse: FilterParse | null;
  filterText: string;
  /** the language `filterText` is typed in */
  filterSyntax: FilterSyntax;
  /** what was in the box in the other language when it was switched (none: nothing, or cleared) */
  otherFilterText?: string;
  /** 「只看这一类」: the class (its id) told apart in eight hues, the others grey (UI-VZ-35) */
  onlyClass?: string | null;
  /** a plugin changed this picture, and the user has not gone on in it themselves since; it filled
   * in the filter; it marked these nodes (of this numbering) (docs/plugins.md, section 5.2) */
  by?: { id: string; name: string };
  filterBy?: { id: string; name: string };
  marks?: Pointed;
  /** its words stand beside the marks; false: there was no room, the line above the picture has them */
  noted?: boolean;
  /** lit for as long as the pointer is on something elsewhere (a row of a plugin's chart):
   * `lightUp` of state/marks.ts */
  hint?: Hint;
  /** where a plugin is looking, as far as it is in this picture (state/pluginLook.ts) */
  looked?: Looked;
}

/** What a plugin points out in a picture, in its order, and its words. They are places: which nodes
 * they are in which numbering changes with the disk, and state/pointed.ts keeps up with it. */
export interface Pointed {
  /** their paths; the same list as long as they are the same marks */
  places: readonly string[];
  generation: number;
  /** below 0: not there any more, or not known just now */
  nodes: readonly number[];
  /** there, but without a block of its own in the picture */
  away?: readonly boolean[];
  /** the program's own names of them, not what the plugin wrote, with their allocated bytes */
  about?: readonly ({ name: string; size: number } | null)[];
  by: { id: string; name: string };
  note: string;
}

/** A block that something is in: how much of it that is (0–1), and what, as the program has it
 * (「events.jsonl · 9.7 GB」). */
export interface HintPart {
  /** the block's key */
  node: number;
  /** null: not known */
  part: number | null;
  label?: string | null;
}

/** What is lit lightly: nodes of this numbering. `inside`: blocks that what is meant is somewhere in,
 * without a block of its own (visual/inside.ts); a number alone is only the block. */
export interface Hint {
  generation: number;
  nodes: readonly number[];
  inside?: readonly (number | HintPart)[];
  special?: "free" | "unknown";
  /** of its bands, `#rrggbb`; the accent without one */
  color?: string;
  /** whose pointer it is, and what is said of it in a corner */
  by?: string;
  says?: string;
}

export type ConnState = "starting" | "ready" | "lost" | "failed";

/** An update the user started that closes SpaceKnife (state/updating.ts). */
export interface Updating {
  /** what the click does; null: this page was loaded after it */
  step: InstallStep | null;
  /** the shell stopped the backend for it, the window goes next */
  leaving: boolean;
  /** … and is still here a minute later */
  late: boolean;
}

export const SETTINGS_PAGES = ["general", "appearance", "treemap", "scan", "classes", "tags", "keys", "plugins", "advanced", "about"] as const;
export type SettingsPageId = (typeof SETTINGS_PAGES)[number];

/** The page shown when settings open: the last one visited, else 「常规」 (UI-W7-01). */
function lastSettingsPage(): SettingsPageId {
  const v = readText("sk.settingsPage");
  return (SETTINGS_PAGES as readonly string[]).includes(v ?? "") ? (v as SettingsPageId) : "general";
}

/** A place in the help (help/docs.ts): a page and, when a link named one, a heading on it. */
export interface HelpLoc {
  page: string;
  anchor: string | null;
  /** where the page was scrolled to when the user left it (history entries) */
  scroll?: number;
}

/** One line of the log panel (W8): a backend event, or a local one (connection). */
export type LoadLevel = "max" | "balanced" | "quiet" | "idle" | "custom";
export type ScanMethod = "auto" | "mft" | "hard";

/** The start page of one 「新扫描」 tab (W1); kept per tab so switching tabs keeps it (UI-W1-02). */
export interface StartForm {
  /** chosen volume (mount point); null = none, or the path box decides */
  picked: string | null;
  path: string;
  method: ScanMethod;
  load: LoadLevel;
  ads: boolean;
  /** last backend check of the typed paths (UI-W1-25) */
  check: PathCheckResult | null;
}

export interface LogEntry {
  seq: number;
  time: string;
  level: "INFO" | "WARNING" | "ERROR";
  /** scan / perm / monitor / delete / snapshot / export / system */
  source: string;
  message: string;
  scanId: string;
  path: string;
}

export interface AppState {
  conn: ConnState;
  connMessage: string;
  serverVersion: string;
  vocab: FilterVocab | null;
  /** the classes with the groups and kinds in them; null until known (or from a backend without) */
  classTree: ClassTree | null;
  /** 「类别粗细」 as just chosen, until the settings have it (state/classLevel.ts) */
  levelAsked: ClassLevel | null;
  volumes: VolumeInfo[];
  /** an MFT scan needs no administrator prompt now (rights already, or the helper is running) */
  volumesElevated: boolean;
  snapshots: SnapshotInfo[];
  scans: Record<string, ScanStatus>;
  tabs: Tab[];
  active: string;
  views: Record<string, ViewData>;
  paletteOpen: boolean;
  inspectorHidden: boolean;
  /** the open plugin (state/plugins.ts); its panel takes the details column's place */
  plugin: OpenPlugin | null;
  /** which folders it is looking at now */
  looking: Looking | null;
  /** what a plugin changed of the picture, and the way back (state/pluginShow.ts): the tabs it
   * changed, those it opened */
  moved: { by: { id: string; name: string }; shown: boolean; note: string; tabs: string[]; opened: string[] } | null;
  /** a part of the window a plugin points at (`data-point`) */
  pointing: { at: string; by: { id: string; name: string }; note: string } | null;
  /** the installed plugins that are on, and where the window offers them (state/plugins.ts) */
  pluginOffers: PluginOffer[];
  /** the plugin's own page is on the screen, over whatever the window draws there */
  pluginOnTop: boolean;
  /** the user wants another plugin while the open one is at work: they are asked first */
  pluginSwitch: PluginSwitch | null;
  /** what the user points to, and is asked for which plugin; what they drag towards one */
  quoteMenu: { quote: Quote; x: number; y: number } | null;
  quoteDrag: { what: string; x: number; y: number; over: boolean } | null;
  /** the plugin that was just installed: its icon is pointed out until it is opened */
  pluginNew: string;
  /** the scan that just finished, until the user goes on (shell/ScanDone.vue) */
  scanDone: string | null;
  /** something is known of an installed plugin that the user has not read */
  pluginsToRead: boolean;
  /** a plugin asked the user to fill in one of its fields (pages/PluginsPage.vue) */
  pluginFill: { plugin: string; field: string } | null;
  /** preferred width of the details column, px (UI-MAIN-64) */
  inspectorWidth: number;
  logOpen: boolean;
  logTab: "log" | "stats";
  /** open the panel by itself when a warning arrives (UI-W8-30) */
  logAuto: boolean;
  /** the user closed the panel: no automatic opening until the next scan starts (W8 待定 5) */
  logDismissed: boolean;
  logs: LogEntry[];
  /** W7: the backend's settings document (null until connected) */
  settings: SettingsState | null;
  settingsPage: SettingsPageId;
  settingsBack: SettingsPageId[];
  settingsForward: SettingsPageId[];
  settingsQuery: string;
  settingsSave: { state: "saved" | "saving" | "error"; message: string };
  /** the tab to go back to when the settings tab is closed with 「完成」 */
  settingsReturnTo: string | null;
  /** the help tab (pages/HelpPage): the page shown, its history and the search */
  help: HelpLoc;
  helpBack: HelpLoc[];
  helpForward: HelpLoc[];
  helpQuery: string;
  /** bumped on every move, so going to the heading already shown scrolls to it again */
  helpNonce: number;
  /** bumped when the size unit base changes, so painted labels are redrawn */
  unitEpoch: number;
  /** the theme on screen (lib/theme.ts): what is painted on canvases, and colours set inline, follow it */
  theme: ThemeName;
  startForms: Record<string, StartForm>;
  toast: string | null;
  /** the delete basket, held by the backend (W5); null until it was read */
  basket: BasketState | null;
  basketOpen: boolean;
  /** the unified context menu (W5-01…24) */
  menu: MenuState | null;
  /** the latest file operation (progress, results, undo window) */
  op: OpProgressEvent | null;
  /** 「导出报告…」 dialog */
  exportOpen: boolean;
  /** macOS without Full Disk Access: the dialog before a scan (shell/FullDiskAccessDialog) */
  fdaPrompt: boolean;
  /** interface language (M7.5): the root re-renders on change, every t() follows */
  lang: Lang;
  /** visualizations the backend offers (visual.list), empty until connected */
  visuals: VisualInfo[];
  /** update checks (updates.v1): what the last one found and the download; null until connected,
   * and from a backend without them */
  update: UpdateStatus | null;
  /** the update card opened from the title bar's badge (shell/UpdateBadge) */
  updateOpen: boolean;
  /** why the last click on one of the card's install buttons did not start the update (the
   * shell's words, 「无法启动更新：…」): the card keeps it until the next click or until it is closed */
  updateInstallError: string | null;
  /** an update that closes SpaceKnife is under way, from the click on; null: none */
  updating: Updating | null;
  /** 「本机磁盘」 (machine.disks): the start page's card and the page; null until first read */
  machine: MachineDisks | null;
  /** Date.now() of that read, 0 before it */
  machineAt: number;
  /** a read of machine.disks is under way */
  machineLoading: boolean;
  /** machine.read_health is under way: the disk whose button started it */
  machineReading: string | null;
  /** why the last machine.read_health read nothing (prompt closed, no way to ask), on that disk */
  machineReadNote: { disk: string; text: string } | null;
}

/** Where the context menu opens and for what (a treemap block or a result row). */
export interface MenuState {
  viewId: string;
  scanId: string;
  /** node id, or an aggregate block's key */
  key: number;
  node: number | null;
  x: number;
  y: number;
  /** the target block in client px: the menu keeps clear of it */
  avoid?: { x: number; y: number; w: number; h: number };
  /** the numbering `key` and `node` were read in (the frame's or the result page's `generation`) */
  generation?: number | null;
}

let nextTab = 1;
export const newTabId = () => `tab-${nextTab++}`;

// in the language guessed at start; applySettings retitles it when the backend's differs
const firstTab: Tab = { id: newTabId(), kind: "start", viewIds: [], focusedPane: 0, title: t("新扫描") };

function initialState(): AppState {
  return {
    conn: "starting",
    connMessage: "",
    serverVersion: "",
    vocab: null,
    classTree: null,
    levelAsked: null,
    volumes: [],
    volumesElevated: false,
    snapshots: [],
    scans: {},
    tabs: [firstTab],
    active: firstTab.id,
    views: {},
    paletteOpen: false,
    inspectorHidden: false,
    plugin: null,
    looking: null,
    moved: null,
    pointing: null,
    pluginOffers: [],
    pluginSwitch: null,
    quoteMenu: null,
    quoteDrag: null,
    pluginOnTop: false,
    pluginNew: "",
    scanDone: null,
    pluginsToRead: false,
    pluginFill: null,
    inspectorWidth: storedInspectorWidth(),
    logOpen: false,
    logTab: "log",
    logAuto: true,
    logDismissed: false,
    logs: [],
    settings: null,
    settingsPage: lastSettingsPage(),
    settingsBack: [],
    settingsForward: [],
    settingsQuery: "",
    settingsSave: { state: "saved", message: "" },
    settingsReturnTo: null,
    help: { page: readText("sk.helpPage") || "index", anchor: null },
    helpBack: [],
    helpForward: [],
    helpQuery: "",
    helpNonce: 0,
    unitEpoch: 0,
    theme: themeName(),
    startForms: {},
    toast: null,
    basket: null,
    basketOpen: false,
    menu: null,
    op: null,
    exportOpen: false,
    fdaPrompt: false,
    lang: getLang(),
    visuals: [],
    update: null,
    updateOpen: false,
    updateInstallError: null,
    updating: null,
    machine: null,
    machineAt: 0,
    machineLoading: false,
    machineReading: null,
    machineReadNote: null,
  };
}

type StoreRefs = { [K in keyof AppState]: ShallowRef<AppState[K]> };

/** The state as it is now (zustand's getState): replaced by every set(). */
let current: AppState = initialState();
const listeners = new Set<(state: AppState, prev: AppState) => void>();

/** The Pinia store: one shallow ref per field of AppState (devtools show them). Read-only by convention. */
export const useAppStore = defineStore("app", () => {
  const refs = {} as Record<keyof AppState, ShallowRef<unknown>>;
  for (const key of Object.keys(current) as (keyof AppState)[]) refs[key] = shallowRef(current[key]);
  return refs as StoreRefs;
});

/** The store bound to the interface's Pinia (state/pinia.ts): usable outside components and in tests. */
export const appStore = () => useAppStore(pinia);

/** The current state (zustand's getState). */
export function get(): AppState {
  return current;
}

/** Merge a patch into the state (zustand's setState): fields not named keep their values. */
export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const partial = typeof patch === "function" ? patch(current) : patch;
  if (partial === current || !partial) return;
  const prev = current;
  current = Object.assign({}, prev, partial);
  const store = appStore() as unknown as Record<keyof AppState, unknown>;
  for (const key of Object.keys(partial) as (keyof AppState)[]) {
    if (!Object.is(prev[key], current[key])) store[key] = current[key];
  }
  for (const cb of listeners) cb(current, prev);
}

/** Called after every set() (zustand's subscribe); returns the unsubscribe. */
export function subscribe(cb: (state: AppState, prev: AppState) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** A reactive read of the state for components: `const tabs = useApp((s) => s.tabs)` (a computed;
 *  `tabs.value` in script, `tabs` in templates). The selector sees the store, so only the fields
 *  it reads are tracked. */
export function useApp<T>(pick: (s: AppState) => T): ComputedRef<T> {
  const store = appStore() as unknown as AppState;
  return computed(() => pick(store));
}

/** Back to the state of a fresh start (tests). */
export function resetState(): void {
  set(initialState());
}

onThemeChange(() => set({ theme: themeName() }));

export function activeTab(s: AppState = get()): Tab {
  return s.tabs.find((t) => t.id === s.active) ?? s.tabs[0]!;
}

/** The view the toolbar acts on: the focused pane of the active scan tab (G7). */
export function focusedViewId(s: AppState = get()): string | null {
  const tab = activeTab(s);
  if (tab.kind !== "scan") return null;
  if (tab.compare) return tab.compare.viewId; // compare mode: the change tree (W6)
  return tab.viewIds[tab.focusedPane] ?? tab.viewIds[0] ?? null;
}

export function patchView(viewId: string, patch: Partial<ViewData>): void {
  set((s) => {
    const cur = s.views[viewId];
    if (!cur) return s;
    return { views: { ...s.views, [viewId]: { ...cur, ...patch } } };
  });
}

const LOG_KEEP = 10000;
let lastLogSeq = 0;
let localSeq = 0;

/** Backend records reach the panel when they are user-facing events or warnings and worse. */
export function addLog(rec: LogRecordEvent): void {
  if (rec.seq <= lastLogSeq) return; // replayed after a reconnect
  lastLogSeq = rec.seq;
  const event = rec.extra.event;
  const level = rec.level === "WARNING" ? "WARNING" : rec.level === "ERROR" || rec.level === "CRITICAL" ? "ERROR" : "INFO";
  if (!event && level === "INFO") return;
  pushLog({ seq: rec.seq, time: rec.time, level, source: event || "system", message: rec.message, scanId: rec.extra.scan_id ?? "", path: rec.extra.path ?? "" });
}

/** A line made by the frontend itself (connection lost / restored). */
export function addLocalLog(level: LogEntry["level"], message: string): void {
  pushLog({ seq: -++localSeq, time: new Date().toISOString(), level, source: "system", message, scanId: "", path: "" });
}

/** A new backend started: its record numbers begin again. */
export function resetLogSeq(): void {
  lastLogSeq = 0;
}

function pushLog(e: LogEntry): void {
  set((s) => {
    const logs = s.logs.length >= LOG_KEEP ? s.logs.slice(-(LOG_KEEP - 1000)) : s.logs.slice();
    logs.push(e);
    const open = !s.logOpen && e.level !== "INFO" && s.logAuto && !s.logDismissed;
    return open ? { logs, logOpen: true, logTab: "log" } : { logs };
  });
}

/** Show / hide the log panel; hiding it by hand stops automatic opening until the next scan (W8 待定 5). */
export function toggleLog(open?: boolean): void {
  const s = get();
  const next = open ?? !s.logOpen;
  set({ logOpen: next, logDismissed: !next });
}

export function readFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

export function readText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeText(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

/** A setting's current value (the default until the backend answered). */
export function setting<T extends boolean | number | string>(s: AppState, key: string, fallback: T): T {
  const v = s.settings?.values[key];
  return (v === undefined ? fallback : v) as T;
}

export function writeFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(message: string, ms = 1800): void {
  set({ toast: message });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), ms);
}

/** Items in the delete basket (toolbar badge, palette). */
export const basketCount = (s: AppState) => s.basket?.items.length ?? 0;

/** The start form of a tab, created from the settings' defaults and the system volume (UI-W1-03, UI-W1-19). */
const defaultForms = new Map<string, { sig: string; form: StartForm }>();

export function startFormOf(s: AppState, tabId: string): StartForm {
  const hit = s.startForms[tabId];
  if (hit) return hit;
  const system = s.volumes.find((v) => v.is_system && !v.reason) ?? s.volumes.find((v) => !v.reason);
  // the same object while nothing it depends on changed: selectors must return stable values
  const sig = `${s.settings?.version ?? -1}|${system?.mount_point ?? ""}`;
  const cached = defaultForms.get(tabId);
  if (cached && cached.sig === sig) return cached.form;
  const form: StartForm = {
    picked: system?.mount_point ?? null,
    path: "",
    method: setting<ScanMethod>(s, "scan.method", "auto"),
    load: setting<LoadLevel>(s, "scan.load_manual", "balanced"),
    ads: setting(s, "scan.ads", false),
    check: null,
  };
  defaultForms.set(tabId, { sig, form });
  return form;
}

export function patchStartForm(tabId: string, patch: Partial<StartForm>): void {
  set((s) => ({ startForms: { ...s.startForms, [tabId]: { ...startFormOf(s, tabId), ...patch } } }));
}

export function patchCompare(tabId: string, patch: Partial<TabCompare>): void {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId && t.compare ? { ...t, compare: { ...t.compare, ...patch } } : t)) }));
}
