// Plugins in the interface (docs/plugins.md).

import { t } from "@/lib/i18n";
import type { PluginAdvisory, PluginInfo, PluginPlace, PluginSource } from "@/protocol/generated";
import type { PluginOffer } from "@/state/plugins";

/** Whether it does anything while plugins are on: switched on, and its files as agreed. */
export const works = (p: Pick<PluginInfo, "enabled" | "state">): boolean => p.enabled && p.state === "good";

/** What the user was told and has not put away yet. */
export const unread = (all: PluginAdvisory[]): PluginAdvisory[] => all.filter((a) => !a.seen);
export const marksOf = (all: PluginAdvisory[]): string[] => all.map((a) => a.mark);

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

/** The plugins that a place of the window shows, in the user's order. */
export const offeredIn = (offers: PluginOffer[], where: PluginPlace["place"]): { plugin: PluginOffer; place: PluginPlace }[] =>
  offers.flatMap((plugin) => plugin.places.filter((x) => x.place === where).map((place) => ({ plugin, place })));

/** Where that is, for the plugin's switches and the dialog before it is installed. */
export function placeText(p: PluginPlace): string {
  const where = { title: t("标题栏"), start: t("开始页"), "scan-done": t("扫描完成时"), details: t("详情栏") }[p.place];
  return p.title ? t("{where}：「{title}」", { where, title: p.title }) : where;
}

/** Where a plugin's page is. */
export const whereText = (at: PluginInfo["opens"][number]): string => ({ left: t("左栏"), right: t("右栏"), bottom: t("底部"), tab: t("整页") })[at];

/** Where a key really is, for the line beside it. */
export const keptText = (kept: string): string => ({ system: t("系统凭据库"), sealed: t("用口令加密的文件"), file: t("没有加密的文件"), memory: t("这次运行") })[kept] ?? kept;
