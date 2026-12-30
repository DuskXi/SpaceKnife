import { spaceknife } from "@spaceknife/plugin/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [vue(), spaceknife()],
  test: { environment: "happy-dom" },
});
