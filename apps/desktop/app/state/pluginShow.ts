// What a plugin may change of the picture (docs/plugins.md, section 5.2). The backend checked what
// is asked for; whether it is the moment for it is decided here, where the user is: they come
// first, and everything goes back to how it was with one click.

import type { FilterSyntax } from "@/lib/filterSyntax";
import { t } from "@/lib/i18n";
import type { PluginAskEvent, PluginShow, PluginShown, ViewSettingsParams } from "@/protocol/generated";
import { activate, call, carried, closeTab, editFilter, openPluginScan, setViewSettings, viewCall } from "@/state/actions";
import { focusedViewId, get, patchView, set, type Tab, toast } from "@/state/store";
import { offered } from "@/state/visuals";
import { hosts } from "@/visual/hosts";
import { registeredLayouts } from "@/visual/registry";

type Of = { id: string; name: string };

/** The pointer in the picture or the toolbar: the user is about to click there. */
const POINTING_MS = 1500;
/** After the picture was changed, for this long no click or key does anything to it: it was meant
 *  for what was there before. */
const SHIELD_MS = 500;

let pointerAt = 0;
let pressed = false;
let theirs = false;
/** they did something since the plugin last changed the picture: what is there now is theirs */
let acted = true;
let shield = 0;

/** The part of the window that a plugin may change; its own column and the line that says what it
 *  did are not in it. */
const inPicture = (e: Event): boolean => {
  const at = e.target instanceof Element ? e.target : null;
  return !!at?.closest(".app-main, .toolbar") && !at.closest(".plugin-column, .plugin-moved");
};

/** What the user does themselves; true: it must not get through (see SHIELD_MS). */
export function noteUser(e: Event): boolean {
  if (!e.isTrusted) return false;
  if (e.type === "pointerup" || e.type === "pointercancel") pressed = false;
  if (e.type === "pointerdown" && get().pointing) set({ pointing: null });
  if (!inPicture(e)) return false;
  if (e.type === "pointermove") pointerAt = Date.now();
  else if (e.type === "pointerdown" || e.type === "wheel" || e.type === "keydown") {
    if (e.type === "pointerdown") pressed = true;
    theirs = acted = true;
    if (get().pointing) set({ pointing: null });
  }
  return e.type !== "pointermove" && e.type !== "pointerup" && Date.now() < shield;
}

/** The user turned to a plugin (chose one of its commands, opened it): it may show things. */
export const turnToPlugin = (): void => void (theirs = false);

/** Why nothing is changed now; "" when it may be. */
async function notNow(hidden: boolean): Promise<string> {
  const s = get();
  if (hidden) return "hidden";
  if (s.paletteOpen || s.menu || document.querySelector(".modal-back, .menu, .ctxmenu")) return "asking";
  const typing = document.hasFocus() && !!document.activeElement?.matches("input, textarea, select");
  if (pressed || typing || Date.now() - pointerAt < POINTING_MS) return "dragging";
  if (!((await window.sk.plugins?.inFront()) ?? true)) return "background";
  // the window is in front and its own page has no keyboard: that is with the plugin's page, which
  // can't take it by itself (docs/plugins.md, section 12, A7)
  if (!document.hasFocus()) theirs = false;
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
let kept: { from: string; views: Map<string, Kept> } | null = null;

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
    patchView(id, { by: undefined, marks: undefined });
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
  if (get().tabs.some((x) => x.id === was.from)) activate(was.from);
  for (const id of moved.opened) if (get().tabs.find((x) => x.id === id && !x.mine)) await closeTab(id);
  return true;
}

/** The line about it is closed; what was changed stays, and so does the way back for the plugin. */
export const dismissMoved = (): void => set((s) => (s.moved ? { moved: { ...s.moved, shown: false } } : {}));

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
  await openPluginScan(scanId, by.name, true);
  const tab = find();
  return tab ? { tab, made: true } : null;
}

async function change(q: PluginShow, by: Of): Promise<Pick<PluginShown, "done" | "not_done">> {
  const done: string[] = [];
  const not: PluginShown["not_done"] = [];
  const no = (what: string, why: string) => void not.push({ what, why });
  const moved = { by, shown: true, note: q.note, tabs: [...(get().moved?.tabs ?? [])], opened: [...(get().moved?.opened ?? [])] };
  if (!kept || acted || get().moved?.by.id !== by.id) {
    kept = { from: get().active, views: new Map() };
    moved.tabs = [];
    moved.opened = [];
  }
  acted = false;

  let viewId = focusedViewId() ?? null;
  if (q.scan_id) {
    const at = await tabOf(q.scan_id, by);
    if (!at) return { done, not_done: [{ what: "scan_id", why: "" }] };
    if (at.made) moved.opened.push(at.tab.id);
    if (at.made || get().active !== at.tab.id) done.push("tab");
    activate(at.tab.id);
    moved.tabs.push(at.tab.id);
    if (at.tab.compare) return { done, not_done: [{ what: "picture", why: "comparing" }] };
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
    if (Object.keys(settings).length) await setViewSettings(id, settings);

    if (q.filter != null) {
      await editFilter(id, q.filter, null, true, "skf");
      const bad = v()?.parse?.diagnostics.find((d) => d.severity === "error");
      if (bad) {
        no("filter", "");
        await editFilter(id, "", null, true, "skf");
      } else {
        await settled(() => (v()?.filter?.text ?? "") === q.filter!.trim() || (!q.filter && !v()?.filter?.active));
        patchView(id, { filterBy: q.filter ? by : undefined });
        done.push("filter");
      }
    }

    if (q.node != null) {
      await settled(() => !!v()?.info);
      if (v()?.info?.generation !== q.generation) no("path", "");
      else {
        if (!q.zoom) await viewCall(id, "view.reveal", { key: q.node });
        else if (q.node === 0) await viewCall(id, "view.home");
        else if (v()?.state.zoom_node !== q.node) await viewCall(id, "view.zoom", { key: q.node });
        done.push(q.marks.length ? "place" : "path");
      }
    }
    patchView(id, { marks: undefined });
    if (q.marks.length) {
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
        patchView(id, { marks: { generation: q.generation, nodes: seen.map((m) => m.node) } });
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
      set({ pointing: { at: q.point_at, by, note: q.note } });
      done.push("point_at");
    }
  }
  if (q.note) done.push("note");
  if (done.length) {
    shield = Date.now() + SHIELD_MS;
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
      const was = await putBack();
      return void (await answer(was ? { done: ["back"] } : { not_done: [{ what: "back", why: "nothing" }] }));
    }
    try {
      await answer(await change(ev.show!, { id: ev.plugin, name: p.name }));
    } catch (err) {
      toast(t("插件「{name}」没能切换视图：{error}", { name: p.name, error: String(err) }));
      await answer({ not_done: [{ what: "picture", why: "" }] });
    }
  };
  running = running.then(run, run);
  return running;
}
