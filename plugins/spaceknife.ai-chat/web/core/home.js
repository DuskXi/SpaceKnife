// The program writes the user's own folder as `~` (docs/plugins.md, section 15), and takes a path either way:
// one the user typed out in full, and the model passed on, goes to it as it is and comes back with `~`. So
// before such a path is held against what the program says, the program is asked how it writes it.

import { flat, onWindows, samePath, within } from "./paths.js";

/** How many places are asked about at most, until one tells which folder `~` is. */
const TRIES = 8;
export const folded = (path) => /^~(?:[\\/]|$)/.test(path);

/** The folder that `written` calls `~`, when `path` is the same place in full; else null. */
function homeOf(path, written) {
  const win = onWindows(path);
  const [all, rest] = [path.replace(win ? /[\\/]+$/ : /\/+$/, ""), written.slice(1).replace(win ? /[\\/]+$/ : /\/+$/, "")];
  return flat(all, win).endsWith(flat(rest, win)) ? all.slice(0, all.length - rest.length) : null;
}

/** `paths` as the program writes them, where they are held against `theirs`, paths of its own. `sure`: false when
 *  it couldn't be asked about one of them (its scan is closed), so that one not found there may be there all the same. */
export async function asWritten(paths, theirs, scan_id) {
  const open = paths.filter((p) => !folded(p) && !theirs.some((x) => samePath(p, x)));
  if (!open.length || !theirs.some(folded)) return { paths, sure: true };
  let sure = open.length <= TRIES;
  for (const path of open.slice(0, TRIES)) {
    const said = (await sk.tools.call("describe", { scan_id, path, top: 1 }).catch(() => null))?.path;
    const home = typeof said === "string" && folded(said) ? homeOf(path, said) : null;
    if (home) {
      const own = (p) => (samePath(p, home) ? "~" : within(p, home) ? `~${onWindows(home) ? p.slice(home.length).replaceAll("/", "\\") : p.slice(home.length)}` : p);
      return { paths: paths.map(own), sure: true };
    }
    if (typeof said !== "string") sure = false;
  }
  return { paths, sure };
}
