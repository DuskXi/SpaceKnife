import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { FONT_MONO, FONT_UI, fontStack } from "./fonts";

describe("font stacks", () => {
  it("quote family names, not generic families", () => {
    expect(fontStack(["Geist Mono", "ui-monospace", "Cascadia Mono", "monospace"])).toBe('"Geist Mono", ui-monospace, "Cascadia Mono", monospace');
  });

  it("give Chinese the bundled Noto Sans SC before the system's fallback (issue #31: SimSun in paths)", () => {
    for (const [stack, generic] of [
      [FONT_UI, "sans-serif"],
      [FONT_MONO, "monospace"],
    ] as const) {
      const cjk = stack.indexOf('"Noto Sans SC"');
      expect(cjk, stack).toBeGreaterThan(0);
      expect(stack.endsWith(generic), stack).toBe(true);
      expect(cjk, stack).toBeLessThan(stack.length - generic.length);
    }
  });

  it("are the stacks the interface's CSS uses", () => {
    const css = readFileSync(fileURLToPath(new URL("../../../../design/build/tokens.css", import.meta.url)), "utf8");
    expect(css).toContain(`--sk-font-family-ui: ${FONT_UI};`);
    expect(css).toContain(`--sk-font-family-mono: ${FONT_MONO};`);
  });
});
