// The user points a plugin to something in the window: blocks of a picture, a class, the free space,
// the picture as a whole (docs/plugins.md, section 5.5). Which things it is their hand says, here; what
// the plugin is told of them the backend looks up. No plugin can do this by itself, and it is no sign
// that the user is back in the plugin: their hand is on the picture still.

import { fmtInt } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { PluginQuoteParams } from "@/protocol/generated";
import { call } from "@/state/actions";
import { type PluginOffer, pluginInSight, whenOpen } from "@/state/plugins";
import { type AppState, get, set, toast } from "@/state/store";

export interface Quote {
  viewId: string;
  /** the numbering that `keys` are of */
  generation: number;
  from: PluginQuoteParams["from"];
  keys?: number[];
  /** a class's id; `free` or `unknown` */
  which?: string;
}

/** The plugins that take it. Of a comparison nothing can be given yet: it is of no one scan. */
export const takers = (s: AppState, viewId: string | null): PluginOffer[] => (viewId && !s.views[viewId]?.state.compare ? s.pluginOffers.filter((p) => p.quotes) : []);

const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err));

export async function quoteTo(id: string, q: Quote): Promise<void> {
  set({ quoteMenu: null });
  const give = async (view: string) => {
    const { given, total } = await call("plugin.quote", { view, view_id: q.viewId, generation: q.generation, from: q.from, keys: q.keys ?? [], which: q.which ?? "" });
    if (given < total) toast(t("指了 {n} 项，交过去最大的 {k} 项", { n: fmtInt(total), k: fmtInt(given) }));
  };
  // (one that is opened for it may change the picture no sooner than one that was open)
  await whenOpen(id, Object.assign((view: string) => give(view).catch(failed), { pointed: true as const })).catch(failed);
}

/** To the one that is open, when it takes it; else the user says to which, where their hand is. */
export function quote(q: Quote, at: { x: number; y: number }): void {
  const s = get();
  const all = takers(s, q.viewId);
  const open = all.find((p) => p.id === s.plugin?.id && s.plugin.phase === "ready" && pluginInSight(s));
  if (open) return void quoteTo(open.id, q);
  if (all.length) set({ quoteMenu: { quote: q, ...at } });
}
