// An update that closes SpaceKnife (shared/install.ts stepQuits), from the click until the window
// goes or the shell says why not. On the way the shell stops the backend (its files must be free),
// and the page's connection ends with it: on purpose, so nothing here is broken and nothing is to be
// said of a lost connection. Only the shell knows when it does that, and says so just before
// (BackendState "updating"): a backend that goes at any other time, while the update is still being
// prepared too, is lost as ever.

import type { InstallStep } from "@/shared/install";

import { get, set } from "./store";

/** The window is still there this long after the shell stopped the backend: the update did not start
 * in time. The shell has 5 s to stop it, 30 s to hear from what puts the new version in place and
 * 10 s to end by force (src-tauri install.rs, lib.rs); the swap gives up on a SpaceKnife that does
 * not quit after 60 s as well (sk_core::update::swap QUIT_TIMEOUT). */
export const LATE_MS = 60_000;

/** How long the shell's word may come after the end of the connection it speaks of. */
export const WORD_MS = 1000;

let late: ReturnType<typeof setTimeout> | undefined;

/** The click: the shell gets the new version ready, the backend still runs. */
export function prepareUpdate(step: InstallStep): void {
  clearTimeout(late);
  set({ updating: { step, leaving: false, late: false } });
}

/** The shell stops the backend now, and the window goes next. */
export function leaveForUpdate(): void {
  clearTimeout(late);
  set((s) => ({ updating: { step: s.updating?.step ?? null, leaving: true, late: false } }));
  late = setTimeout(() => set((s) => ({ updating: s.updating && { ...s.updating, late: true } })), LATE_MS);
}

/** It did not start: SpaceKnife goes on as it was. */
export function stayAfterAll(): void {
  clearTimeout(late);
  if (get().updating) set({ updating: null });
}
