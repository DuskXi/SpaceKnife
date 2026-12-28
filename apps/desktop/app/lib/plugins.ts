// Plugins in the interface (docs/plugins.md).

import { t } from "@/lib/i18n";
import type { PluginSource } from "@/protocol/generated";

/** Where a plugin comes from, as every place that shows one says it (section 8.1). */
export function sourceBadge(kind: PluginSource["kind"]): string {
  if (kind === "official") return t("官方");
  if (kind === "listed") return t("第三方，不保证风险");
  return t("第三方，未经审核");
}
