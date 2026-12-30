import type { Plugin } from "vite";

export interface Options {
  /**
   * What the preview shows: `sample` (the default), a disk that doesn't exist, or `mine`, the scans that
   * SpaceKnife has saved on this computer. For once: `SK_DATA=mine npm run dev`.
   */
  data?: "sample" | "mine";
}

/** For vite.config.ts: the preview (`vite`) and a build that SpaceKnife takes (`vite build`). */
export function spaceknife(options?: Options): Plugin;
