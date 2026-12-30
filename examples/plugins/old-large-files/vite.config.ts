import { spaceknife } from "@spaceknife/plugin/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [spaceknife()],
  test: { environment: "happy-dom" },
});
