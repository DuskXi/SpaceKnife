// Before the first plugin of a run is shown, the shell tries whether its page is kept in, which takes a
// moment (docs/plugins.md, section 2.1, 9). When the user has plugins, that is done ahead, while they
// are at nothing: making a web view takes the window's own thread for a little.

import { get } from "@/state/store";

/** The user did nothing for so long, and no scan runs. */
const QUIET_MS = 5000;
const LOOK_MS = 1000;
/** As large as a page beside the picture, all but a corner of it out of the window: one that is hidden
 *  is slowed down by the web view. */
const PLACE = { width: 320, height: 600, corner: 4 };

let acted = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let over = false;

export const noteForWarm = (): void => void (acted = Date.now());

/** Some plugin can be opened: the check is wanted, once. */
export function warmWhenQuiet(): void {
  if (over || timer !== undefined || !window.sk.plugins) return;
  acted ||= Date.now();
  timer = setInterval(() => {
    const s = get();
    const stop = () => ((over = true), clearInterval(timer), (timer = undefined));
    if (s.plugin) return stop(); // one was opened: it was done then
    const busy = Object.values(s.scans).some((x) => x.state === "scanning" || x.state === "queued");
    if (busy || document.hidden || !s.pluginOffers.length || Date.now() - acted < QUIET_MS) return;
    stop();
    window.sk.plugins?.warm({ x: window.innerWidth - PLACE.corner, y: window.innerHeight - PLACE.corner, width: PLACE.width, height: PLACE.height });
  }, LOOK_MS);
}

/** For the tests. */
export function resetWarm(): void {
  clearInterval(timer);
  [timer, over, acted] = [undefined, false, 0];
}
