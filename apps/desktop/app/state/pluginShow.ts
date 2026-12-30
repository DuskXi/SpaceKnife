// What a plugin may change of the picture (docs/plugins.md, section 5.2). The backend checked what
// is asked for; whether it is the moment for it is decided here, where the user is: they come
// first, and everything goes back to how it was with one click.

import type { FilterSyntax } from "@/lib/filterSyntax";
import { t } from "@/lib/i18n";
import type { PluginAskEvent, PluginShow, PluginShown, ViewSettingsParams } from "@/protocol/generated";
import { activate, call, carried, closeTab, editFilter, openPluginScan, setViewSettings, viewCall } from "@/state/actions";
import { dismissMarks } from "@/state/marks";
import { movePlugin, putBeside } from "@/state/plugins";
import "@/state/pointed"; // keeps the marks on their places
import { activeTab, focusedViewId, get, patchView, set, type Tab, toast } from "@/state/store";
import { offered } from "@/state/visuals";
import { hosts } from "@/visual/hosts";
import { registeredLayouts } from "@/visual/registry";

type Of = { id: string; name: string };

/** The pointer in the picture or the toolbar: the user is about to click there. */
const POINTING_MS = 1500;
/** After the picture was changed, for this long no click or key does anything to it: it was meant
 *  for what was there before. */
const SHIELD_MS = 500;
const BACK_MS = 300;
/** How long a view takes at most to be in sight, when nothing lies over it. */
const THERE_MS = 500;

/** The user went on in the window with the keyboard still in the plugin (the wheel): theirs for a while. */
const ELSEWHERE_MS = 30_000;

/** What is under the pointer is about to be something else, or just was: no click or key gets to it for
 *  a moment. Also when a plugin's page goes from there, by itself or not: what was meant for it would
 *  meet a button of the program's. */
export const holdOff = (): void => void (shield = Date.now() + SHIELD_MS);

/** A plugin's page is gone by itself (it crashed, was ended, is loaded anew), and the user may be
 *  typing in it still: their next letters would be the window's shortcuts, one of which puts what is
 *  selected into the basket. No key gets there until they stop. Not when they were typing in a field of
 *  the window: those are meant for it. */
let keysTill = 0;
/** when the window's own page got the keyboard last: with the plugin's gone it comes here by itself */
let backAt = 0;
export function pageGone(): void {
  const here = document.hasFocus() && Date.now() - backAt > BACK_MS;
  if (here && document.activeElement?.matches("input, textarea, select")) return;
  holdOff();
  keysTill = shield;
}

/** The same on the clock of the events (`timeStamp`), and no later than the press that brought it; Infinity:
 *  it isn't here. */
let cameAt = 0;
/** A key that a page has no use for, WebKit gives to whoever has the keyboard once the page has said so, and
 *  the page takes as long over it as it likes: a plugin could keep what the user types to it until they are
 *  back in the window (Delete puts what is selected into the basket). What was pressed before the keyboard
 *  came here wasn't meant for here. */
const LATE_MS = 600_000;
/** How long the pointer's moves take to get here, at the least. Where that is a second, the events are on
 *  another clock (an X server's elsewhere): what they say of when a key was pressed is worth nothing, and the
 *  user would wait that long for their own keys. So is a key of more than LATE_MS ago, should none have moved. */
let behind = Infinity;
const OTHER_CLOCK_MS = 1000;
function handedOn(e: Event): boolean {
  if (e.type !== "keydown" || !get().plugin || (behind < Infinity && behind > OTHER_CLOCK_MS)) return false;
  // (a key can be here before this page has heard that the keyboard is. That it has gone it heard, but not
  // that it is back: from now on)
  if (cameAt === Infinity && document.hasFocus()) cameAt = performance.now();
  return e.timeStamp < cameAt && performance.now() - e.timeStamp < LATE_MS;
}

/** The keyboard went from here to the plugin's page. When it is here again though nobody asked for it
 *  (the user comes back from another window, and the plugin's page is gone or put away by now), what
 *  they type is still meant for that page: no key gets anywhere until they stop. */
let lent = false;
function lost(): void {
  promised = 0;
  cameAt = Infinity;
  const view = get().plugin?.view;
  // (or it went to another window: that one is in front)
  if (view) void window.sk.plugins?.inFront().then((front) => front && !document.hasFocus() && get().plugin?.view === view && (lent = true));
}
/** When it was said that the plugin's page is to have the keyboard, which it hasn't yet; 0: it wasn't. A
 *  page that isn't in sight never gets it (it may be hidden, or go on out of the window): when it is. */
let promised = 0;
export function giveKeys(): void {
  promised = Date.now();
  if (get().pluginOnTop) window.sk.plugins?.focus(true);
}
/** The page is in sight now. */
export const inSight = (): void => void (promised && window.sk.plugins?.focus(true));
/** It is put away: it isn't going to be in sight for that. */
export function putAway(): void {
  if (promised) takeKeys();
  else keysBack();
}
/** Something here is used, or gets the focus, before it is there: it stays here. (This page has the
 *  keyboard all the time then, so that the shell is told nothing.) */
function stays(at: EventTarget | null): void {
  if (promised && !(at instanceof Element && at.closest(".plugin-place"))) takeKeys();
}

/** The user wants the keyboard here, or something here needs it. */
export function takeKeys(): void {
  lent = false;
  promised = 0;
  window.sk.plugins?.focus(false);
}
/** Whether the user was with the plugin's page, or on the way there, when the program asked them
 *  something: only then they go back to it. A question mustn't bring them there: where the keyboard is
 *  tells whether they are with the plugin (docs/plugins.md, section 5.2; review 47-01). */
let wereThere: Promise<boolean> = Promise.resolve(false);
export function keysForQuestion(): void {
  const [there, before] = [promised > 0 || !document.hasFocus(), lent];
  // (another window is in front: it is where it was when they went there)
  const look = async () => (((await window.sk.plugins?.inFront()) ?? true) ? there : before);
  wereThere = look().catch(() => false);
  takeKeys();
}
export const keysAfterQuestion = async (): Promise<void> => void ((await wereThere) && giveKeys());
/** Nobody asks for it, but the page that has it is not in sight any more. */
export function keysBack(): void {
  promised = 0; // (nor does the next page get it)
  if (!document.hasFocus()) window.sk.plugins?.focus(false);
}

let pointerAt = 0;
let pressed = false;
/** The user is using the window: since when, and whether its own page had the keyboard meanwhile.
 *  Over once they are back in the plugin. */
let theirs: { at: number; keyboard: boolean } | null = null;
/** they did something in the picture since the plugin last changed it: what is there now is theirs */
let acted = true;
/** the picture is being changed, or just was: what they do now was meant for the one before */
let changing = false;
let shield = 0;
/** a press that was held off: its click is too */
let swallowed = false;
/** they did something while it was being changed: the rest is left */
let stopped = false;

const PRESSES = ["mousedown", "click", "dblclick", "contextmenu"];

/** The part of the window that a plugin may change. Keys belong to it from wherever nothing else
 *  takes them: the picture itself can't have the keyboard. */
const inPicture = (at: Element, type: string): boolean =>
  !at.closest(".plugin-column, .plugin-moved, .modal-back") && (type === "keydown" ? !at.closest(".titlebar, .window-btns") : !!at.closest(".app-main, .toolbar"));

/** What the user does themselves; true: it must not get through. */
export function noteUser(e: Event): boolean {
  if (!e.isTrusted) return false;
  if (e.type === "pointermove") behind = Math.min(behind, performance.now() - e.timeStamp || 0);
  if (handedOn(e)) return true;
  // (not the key that they went there with, nor what they type before it is there)
  if (e.type === "keydown" && promised && Date.now() - promised > THERE_MS) stays(null);
  if (e.type === "keydown" && Date.now() < keysTill) return (holdOff(), (keysTill = shield), true);
  if (e.type === "pointerup" || e.type === "pointercancel") pressed = false;
  if (e.type === "pointerdown") {
    keysTill = 0; // they are here now
    cameAt = Math.min(cameAt, e.timeStamp);
    stays(e.target);
  }
  if (e.type === "pointerdown" && get().pointing) set({ pointing: null });
  const at = e.target instanceof Element ? e.target : null;
  if (!at) return false;
  const press = e.type === "pointerdown" || e.type === "wheel" || e.type === "keydown";
  // the plugin's title or edge held: they are just putting it somewhere
  if (e.type === "pointerdown" && at.closest(".plugin-placer, .col-resizer")) pressed = true;
  // the way back, another tab: theirs as well, but nothing of the picture
  if (press && at.closest(".plugin-moved, .titlebar, .window-btns")) theirs = { at: Date.now(), keyboard: document.hasFocus() };
  if (!inPicture(at, e.type)) return false;
  const held = changing || Date.now() < shield;
  // somebody who clicks on and on hasn't seen yet that it is another picture: till they stop
  if (held && (e.type === "pointerdown" || e.type === "keydown")) holdOff();
  if (e.type === "pointermove") pointerAt = Date.now();
  if (press) {
    theirs = { at: Date.now(), keyboard: document.hasFocus() };
    if (get().pointing) set({ pointing: null });
    if (held) stopped = true;
    else {
      acted = true;
      // seen: a click in the picture or Esc puts out what was marked
      if (e.type === "pointerdown" ? at.closest(".treemap") : (e as KeyboardEvent).key === "Escape") dismissMarks();
    }
    if (e.type === "pointerdown") [pressed, swallowed] = [true, held];
    return held;
  }
  if (!PRESSES.includes(e.type)) return false;
  const part = swallowed;
  if (e.type === "click" || e.type === "contextmenu") swallowed = false;
  return held || part;
}

if (typeof window !== "undefined") {
  window.addEventListener("focus", () => {
    // WebKit says so too when this page becomes the one that has the keyboard in a window that isn't in
    // front (macOS: the plugin's page was put away meanwhile). It says it again when the user is back, and
    // only then do the next moments count
    if (!document.hasFocus()) return;
    backAt = Date.now();
    cameAt = Math.min(cameAt || Infinity, performance.now());
    if (theirs) theirs.keyboard = true;
    // (not the pointer: who clicks here from the page means what is here)
    if (lent) keysTill = Date.now() + SHIELD_MS;
    lent = false;
  });
  window.addEventListener("blur", lost);
  window.addEventListener("focusin", (e) => stays(e.target));
}

/** The user turned to a plugin (chose one of its commands, opened it): it may show things. */
export const turnToPlugin = (): void => void (theirs = null);

/** Why nothing is changed now; "" when it may be. */
async function notNow(hidden: boolean): Promise<string> {
  const s = get();
  if (hidden) return "hidden";
  if (s.paletteOpen || s.menu || document.querySelector(".modal-back, .menu, .ctxmenu")) return "asking";
  const typing = document.hasFocus() && !!document.activeElement?.matches("input, textarea, select");
  if (pressed || typing || Date.now() - pointerAt < POINTING_MS) return "dragging";
  if (!((await window.sk.plugins?.inFront()) ?? true)) return "background";
  // the window is in front, and its own page had the keyboard and has it no more: that is with the
  // plugin's page now, which can't take it by itself (docs/plugins.md, section 12, A7)
  if (theirs && document.hasFocus()) theirs.keyboard = true;
  else if (theirs && (theirs.keyboard || Date.now() - theirs.at > ELSEWHERE_MS)) theirs = null;
  return theirs ? "theirs" : "";
}

// ------------------------------------------------------------------ how it was before

interface Kept {
  settings: ViewSettingsParams;
  zoom: number;
  selected: number | null;
  /** the numbering of those two */
  generation: number | undefined;
  text: string;
  syntax: FilterSyntax;
  filterBy: Of | undefined;
}
/** `tab`: the plugin was in a tab of its own, and moved beside the picture */
let kept: { from: string; tab: boolean; views: Map<string, Kept> } | null = null;

function keep(viewId: string): void {
  const v = get().views[viewId];
  if (!kept || !v || kept.views.has(viewId)) return;
  kept.views.set(viewId, {
    settings: carried(v.state),
    zoom: v.state.zoom_node,
    selected: v.state.selected ?? null,
    generation: v.info?.generation,
    text: v.filterText,
    syntax: v.filterSyntax,
    filterBy: v.filterBy,
  });
}

/** Everything back to how it was before the plugin changed it; false: it changed nothing. */
export async function putBack(): Promise<boolean> {
  const { moved } = get();
  const was = kept;
  if (!moved || !was) return false;
  kept = null;
  set({ moved: null, pointing: null });
  for (const [id, k] of was.views) {
    const v = get().views[id];
    if (!v) continue;
    patchView(id, { by: undefined, marks: undefined, noted: undefined });
    await setViewSettings(id, k.settings);
    if (v.filterText !== k.text || v.filterSyntax !== k.syntax) await editFilter(id, k.text, null, true, k.syntax);
    patchView(id, { filterBy: k.filterBy });
    // the tree may have been numbered anew: then the numbers are of other folders
    const same = get().views[id]?.info?.generation === k.generation;
    if (!same || k.zoom === 0) await viewCall(id, "view.home");
    else if (get().views[id]?.state.zoom_node !== k.zoom) await viewCall(id, "view.zoom", { key: k.zoom });
    await viewCall(id, "view.select", { key: same ? k.selected : null });
    patchView(id, { by: undefined });
  }
  if (was.tab) movePlugin("tab", false);
  else if (get().tabs.some((x) => x.id === was.from)) activate(was.from);
  for (const id of moved.opened) if (get().tabs.find((x) => x.id === id && !x.mine)) await closeTab(id);
  return true;
}

/** The line about it is closed, the marks go; what was changed stays, and so does the way back for
 *  the plugin. */
export function dismissMoved(): void {
  dismissMarks();
  set((s) => (s.moved ? { moved: { ...s.moved, shown: false } } : {}));
}

// ------------------------------------------------------------------ doing it

const settled = async (test: () => boolean, ms = 4000): Promise<boolean> => {
  for (let i = 0; i < ms / 50; i++) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return test();
};

/** The tab that shows the scan; opened when there is none. */
async function tabOf(scanId: string, by: Of): Promise<{ tab: Tab; made: boolean } | null> {
  const find = () => get().tabs.find((x) => x.kind === "scan" && x.scanId === scanId);
  const there = find();
  if (there) return { tab: there, made: false };
  await openPluginScan(scanId, by.name, null);
  const tab = find();
  return tab ? { tab, made: true } : null;
}

/** Where only the program speaks: beside the basket nobody is told to delete anything, and the
 *  details have a button that leads there. */
const OURS = ["basket", "details"];

/** As the scan has it (tools/mod.rs `plain_path`): Windows' `\\?\C:\…` is `C:\…`. */
const plain = (path: string): string => path.trim().replace(/^(?:\\\\|\/\/)\?[\\/](?=.:)/, "");

async function change(q: PluginShow, by: Of): Promise<Pick<PluginShown, "done" | "not_done">> {
  const done: string[] = [];
  const not: PluginShown["not_done"] = [];
  const no = (what: string, why: string) => void not.push({ what, why });
  const moved = { by, shown: true, note: q.note, tabs: [...(get().moved?.tabs ?? [])], opened: [...(get().moved?.opened ?? [])] };
  if (!kept || acted || get().moved?.by.id !== by.id) {
    kept = { from: get().active, tab: false, views: new Map() };
    moved.tabs = [];
    moved.opened = [];
  }
  acted = stopped = false;
  set({ pointing: null }); // what is said now is not about what was pointed at before

  // one with two scans side by side is the user's work: not even gone to
  if (q.scan_id && get().tabs.some((x) => x.kind === "scan" && x.scanId === q.scan_id && x.compare)) return { done, not_done: [{ what: "picture", why: "comparing" }] };
  // from its own tab to beside the picture, where it can be there: the user sees both
  if (activeTab().kind === "plugin") kept.tab = putBeside();
  let viewId = focusedViewId() ?? null;
  if (q.scan_id) {
    const at = await tabOf(q.scan_id, by);
    if (!at) return { done, not_done: [{ what: "scan_id", why: "" }] };
    if (at.made) moved.opened.push(at.tab.id);
    // a large one takes a while: what they did meanwhile was in the picture that is still there
    if (stopped) return { done, not_done: [{ what: "picture", why: "theirs" }] };
    if (at.made || get().active !== at.tab.id) done.push("tab");
    activate(at.tab.id);
    moved.tabs.push(at.tab.id);
    viewId = at.tab.viewIds[at.tab.focusedPane] ?? at.tab.viewIds[0] ?? null;
  }
  if (viewId && q.scan_id) {
    const id = viewId;
    if (!moved.opened.includes(get().active)) keep(id);
    const v = () => get().views[id];

    const settings: ViewSettingsParams = {};
    if (q.visual) {
      const there = offered(get().visuals, registeredLayouts(), false).some((o) => o.info.id === q.visual && o.enabled);
      if (there) ((settings.visual = q.visual), done.push("visual"));
      else no("visual", "");
    }
    if (q.depth) ((settings.detail = q.depth), done.push("depth"));
    if (q.colors) ((settings.color_mode = q.colors as ViewSettingsParams["color_mode"]), done.push("colors"));
    if (stopped) {
      for (const what of done.splice(done.includes("tab") ? 1 : 0)) no(what, "theirs");
    } else if (Object.keys(settings).length) await setViewSettings(id, settings);

    if (q.filter != null && stopped) no("filter", "theirs");
    else if (q.filter != null) {
      const was = v();
      await editFilter(id, q.filter, null, true, "skf");
      const bad = v()?.parse?.diagnostics.find((d) => d.severity === "error");
      if (bad) {
        // theirs, if there was one, is as it was
        no("filter", "");
        await editFilter(id, was?.filterText ?? "", null, true, was?.filterSyntax);
        patchView(id, { filterBy: was?.filterBy });
      } else {
        await settled(() => stopped || (v()?.filter?.text ?? "") === q.filter!.trim() || (!q.filter && !v()?.filter?.active));
        patchView(id, { filterBy: q.filter ? by : undefined });
        done.push("filter");
      }
    }

    if (q.node != null) {
      await settled(() => stopped || !!v()?.info);
      if (stopped) no("path", "theirs");
      else if (v()?.info?.generation !== q.generation) no("path", "");
      else {
        if (!q.zoom) await viewCall(id, "view.reveal", { key: q.node });
        else if (q.node === 0) await viewCall(id, "view.home");
        else if (v()?.state.zoom_node !== q.node) await viewCall(id, "view.zoom", { key: q.node });
        done.push(q.marks.length ? "place" : "path");
      }
    }
    patchView(id, { marks: undefined, noted: undefined });
    if (q.marks.length && stopped) no("highlight", "theirs");
    else if (q.marks.length) {
      await settled(() => {
        const f = v()?.frame;
        return !!f && f.info.seq === v()?.info?.seq;
      });
      const f = v()?.frame;
      const room = (node: number) => {
        const row = f?.rowOf(node) ?? -1;
        const b = row >= 0 ? hosts.get(id)?.boundsCss(row) : null;
        return !!b && b.w >= 4 && b.h >= 4;
      };
      const seen = q.marks.filter((m) => room(m.node));
      for (const m of q.marks) if (!seen.includes(m)) no(m.path, "small");
      if (seen.length) {
        patchView(id, { marks: { places: seen.map((m) => plain(m.path)), generation: q.generation, nodes: seen.map((m) => m.node), by, note: q.note } });
        done.push("highlight");
      }
    }
    patchView(id, { by });
  }
  let pointed = false;
  if (q.point_at) {
    const e = document.querySelector(`[data-point="${q.point_at}"]`);
    const r = e?.getBoundingClientRect();
    pointed = !!r && r.width > 0 && r.height > 0;
    if (!pointed) no("point_at", "not_there");
    else {
      set({ pointing: { at: q.point_at, by, note: OURS.includes(q.point_at) ? "" : q.note } });
      done.push("point_at");
    }
  }
  if (q.note && pointed && OURS.includes(q.point_at)) no("note", "ours");
  else if (q.note && !pointed && activeTab().kind !== "scan") no("note", "not_there"); // its line is above a picture
  else if (q.note) done.push("note");
  if (done.length) {
    // what is said beside the place that is pointed at isn't said twice
    const changed = done.some((d) => d !== "point_at" && d !== "note");
    set({ moved: { ...moved, note: pointed ? "" : q.note, shown: changed || (!!q.note && !pointed) } });
  }
  return { done, not_done: not };
}

let running = Promise.resolve();
/** `show` of a plugin's page: done, or why not now; the backend hears it either way. */
export function showForPlugin(ev: PluginAskEvent, p: { name: string; view: string; hidden: boolean }): Promise<void> {
  const answer = (a: Partial<PluginShown>): Promise<unknown> => {
    const id = focusedViewId() ?? null;
    const st = id ? get().views[id]?.state : undefined;
    const shown: PluginShown = { not_now: "", done: [], not_done: [], visual: st?.visual ?? "", colors: st?.color_mode ?? "", depth: st?.detail ?? 0, ...a };
    return call("plugin.answer", { view: ev.view, request: ev.request, path: null, may: null, shown, view_id: id }).catch(() => undefined);
  };
  const run = async (): Promise<void> => {
    const why = await notNow(p.hidden);
    if (why) return void (await answer({ not_now: why }));
    if (ev.show!.back) {
      // as any other change: what the user does now was meant for the picture before
      changing = true;
      const was = await putBack().finally(() => (changing = false));
      if (was) holdOff();
      return void (await answer(was ? { done: ["back"] } : { not_done: [{ what: "back", why: "nothing" }] }));
    }
    try {
      changing = true;
      const did = await change(ev.show!, { id: ev.plugin, name: p.name });
      changing = false;
      if (did.done.length) holdOff();
      await answer(did);
    } catch (err) {
      changing = false;
      toast(t("插件「{name}」没能切换视图：{error}", { name: p.name, error: String(err) }));
      await answer({ not_done: [{ what: "picture", why: "" }] });
    }
  };
  running = running.then(run, run);
  return running;
}
