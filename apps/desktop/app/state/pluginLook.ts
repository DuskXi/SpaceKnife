// Which folders the open plugin is looking at now, found in the pictures on the screen (docs/plugins.md,
// section 5.8). The backend says it from what the plugin asks the tools for. Nothing of the picture
// changes: an outline on what is drawn there, and a word in the status bar.

import type { PluginLook } from "@/protocol/generated";
import { call } from "@/state/actions";
import { activeTab, type AppState, get, patchView, setting, subscribe } from "@/state/store";

export interface Looking {
  /** the plugin's view, and its name */
  view: string;
  name: string;
  places: PluginLook[];
}
/** What of it is in a picture: the blocks that are it, and those it is a part of, with its name. */
export interface Looked {
  generation: number;
  by: string;
  blocks: { key: number; inside: string }[];
}

/** The pictures change while files do: looked up again at most so often. */
const AGAIN_MS = 250;

/** what was looked up, by view */
const known = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** The views on the screen, with the places of their scan. */
function wanted(s: AppState): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const l = s.looking;
  const tab = activeTab(s);
  if (!l || tab.kind !== "scan" || tab.compare || !setting(s, "plugins.show_looking", true)) return out;
  for (const id of tab.viewIds) {
    const of = s.views[id]?.state.scan_id;
    const paths = l.places.filter((p) => p.scan_id === of && p.path).map((p) => p.path);
    if (paths.length) out.set(id, paths);
  }
  return out;
}

async function find(): Promise<void> {
  timer = undefined;
  const s = get();
  const all = wanted(s);
  for (const id of [...known.keys()]) {
    if (all.has(id)) continue;
    known.delete(id);
    if (s.views[id]?.looked) patchView(id, { looked: undefined });
  }
  for (const [id, paths] of all) {
    const v = s.views[id]!;
    const what = JSON.stringify([paths, v.info?.seq]);
    if (known.get(id) === what) continue;
    known.set(id, what);
    const by = s.looking!.name;
    const r = await call("view.lit", { view_id: id, nodes: null, generation: null, paths, class_id: null, filter: null, syntax: "skf", tag: null, special: "" }).catch(() => null);
    if (known.get(id) !== what || !get().views[id]) continue; // something else by now
    // (the folder that the picture shows would be all of it: the status bar says that)
    const root = get().views[id]?.info?.root?.key;
    const blocks = r ? [...r.nodes.map((key) => ({ key, inside: "" })), ...r.inside.map((i) => ({ key: i.key, inside: i.name }))].filter((b) => b.key !== root) : [];
    patchView(id, { looked: blocks.length ? { generation: r!.generation, by, blocks } : undefined });
  }
}

let last: unknown[] = [];
subscribe((s) => {
  if (!s.looking && !known.size) return;
  const tab = activeTab(s);
  const now = [s.looking, s.active, setting(s, "plugins.show_looking", true), ...tab.viewIds.map((id) => s.views[id]?.info?.seq)];
  if (now.length === last.length && now.every((x, i) => x === last[i])) return;
  const at = now[0] !== last[0] || !s.looking;
  last = now;
  if (at) {
    clearTimeout(timer);
    void find();
  } else timer ??= setTimeout(() => void find(), AGAIN_MS);
});

/** The end of a path, for the status bar. */
export function endOf(path: string): string {
  const cut = path.split(/[\\/]/).filter(Boolean);
  const sep = path.includes("\\") ? "\\" : "/";
  return cut.length > 2 ? `…${sep}${cut.slice(-2).join(sep)}` : path;
}
