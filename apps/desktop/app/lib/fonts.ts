// The design's font stacks (design/tokens/type.tokens.json) as the canvases' `font` takes them,
// so the treemap, the flame graph and the polar flame graph draw with the same stacks as the
// interface's CSS (--sk-font-family-ui / -mono): Chinese falls to the bundled Noto Sans SC, not to
// the system's monospace fallback (SimSun on Chinese Windows, issue #31).

import { tokens } from "@design/tokens";

/** Generic families: written bare, as CSS writes them. */
const GENERIC = new Set(["serif", "sans-serif", "monospace", "system-ui", "ui-monospace", "ui-sans-serif", "ui-serif", "cursive", "fantasy"]);

/** A list of families as CSS and a canvas `font` write it: names quoted, generic families not. */
export function fontStack(names: readonly string[]): string {
  return names.map((n) => (GENERIC.has(n) ? n : `"${n}"`)).join(", ");
}

/** The interface's text. */
export const FONT_UI = fontStack(tokens.font.family.ui);
/** Sizes, numbers and paths (tabular). */
export const FONT_MONO = fontStack(tokens.font.family.mono);
