// Plugins in the interface (docs/plugins.md).

import { t } from "@/lib/i18n";
import type { PluginAdvisory, PluginInfo, PluginSource } from "@/protocol/generated";

/** Whether it does anything while plugins are on: switched on, and its files as agreed. */
export const works = (p: Pick<PluginInfo, "enabled" | "state">): boolean => p.enabled && p.state === "good";

/** What the user was told and has not put away yet. */
export const unread = (all: PluginAdvisory[]): PluginAdvisory[] => all.filter((a) => !a.seen);
export const entriesOf = (all: PluginAdvisory[]): number[] => all.map((a) => a.entry);

/** Where a plugin comes from, as every place that shows one says it (section 8.1). */
export function sourceBadge(kind: PluginSource["kind"]): string {
  if (kind === "official") return t("官方");
  if (kind === "listed") return t("第三方，不保证风险");
  return t("第三方，未经审核");
}

/** A repository's address as it is typed: with the plugin's folder in it. */
export const repositoryOf = (s: PluginSource): string => (s.path ? `${s.url}#${s.path}` : s.url);

/** Who made it: known for the program's own; anyone else only says so. */
export function authorText(p: Pick<PluginInfo, "author" | "source">): string {
  if (!p.author) return "";
  return p.source.kind === "official" ? t("作者 {author}", { author: p.author }) : t("自称作者 {author}", { author: p.author });
}
