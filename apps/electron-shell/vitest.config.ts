// Unit tests of the main process's modules (src/main/*.test.ts): no window. plainfs.test.ts runs
// Electron as Node.

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["vitest.setup.ts"],
    include: ["src/main/**/*.test.ts"],
  },
});
