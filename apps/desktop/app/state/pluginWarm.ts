// Before the first plugin of a run is shown, the shell tries whether its page is kept in, which takes a
// moment (docs/plugins.md, section 2.1, 9). When the user has plugins, that is done ahead, while they
// are at nothing: making a web view takes the window's own thread for a little.

import { t } from "@/lib/i18n";
import { get, toast } from "@/state/store";

/** The user did nothing for so long, and no scan runs. */
const QUIET_MS = 5000;
const LOOK_MS = 1000;
const TOLD = "sk.pluginEndedTold";
/** As large as a page beside the picture, all but a corner of it out of the window: one that is hidden
 *  is slowed down by the web view. */
const PLACE = { width: 320, height: 600, corner: 4 };

let acted = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let over = false;

export const noteForWarm = (): void => void (acted = Date.now());

/** On Linux with WebKitGTK nothing is tried ahead: where the system's sandbox can't be had, the web view
 *  ends the whole program (section 2.1, 9). What the user is told when that seems to have been so. */
function tell(news: string): void {
  const told = localStorage.getItem(TOLD) !== null;
  if (news !== "ended") return localStorage.removeItem(TOLD);
  if (told) return; // once: it stays so until a plugin is opened again
  localStorage.setItem(TOLD, "1");
  toast(t("上次打开插件时程序意外停了，可能是系统的沙箱造成的。再打开插件会再试一次；又停的话，以后就不用它，插件照样能用"), 15_000);
}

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
    void window.sk.plugins?.warm({ x: window.innerWidth - PLACE.corner, y: window.innerHeight - PLACE.corner, width: PLACE.width, height: PLACE.height }).then(tell, () => undefined);
  }, LOOK_MS);
}

/** For the tests. */
export function resetWarm(): void {
  clearInterval(timer);
  [timer, over, acted] = [undefined, false, 0];
}
