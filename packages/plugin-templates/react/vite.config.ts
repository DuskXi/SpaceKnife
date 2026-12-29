import { spaceknife } from "@spaceknife/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), spaceknife()],
  test: { environment: "happy-dom" },
});
