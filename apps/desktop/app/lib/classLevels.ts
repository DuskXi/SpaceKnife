// The words of 「类别粗细」 (UI-VZ-35).

import type { ClassLevel, ClassTree } from "./classTree";
import { t } from "./i18n";

export const levelName = (l: ClassLevel): string => ({ coarse: t("粗"), medium: t("中"), fine: t("细") })[l];

/** How many classes and groups there are; null before the tree is known. */
export const classCounts = (tree: ClassTree | null): { classes: number; groups: number } | null =>
  tree && { classes: tree.nodes.filter((n) => n.level === 1).length, groups: tree.nodes.filter((n) => n.level === 2).length };

/** What a level tells apart. */
export function levelHint(l: ClassLevel, n: { classes: number; groups: number } | null): string {
  if (l === "fine") return t("语言和格式");
  return l === "coarse" ? t("{n} 类", { n: n?.classes ?? 10 }) : t("{n} 组", { n: n?.groups ?? 36 });
}
