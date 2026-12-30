// The program writes the user's own folder as `~` (docs/plugins.md, section 15), and takes a path either way:
// one the user typed out in full, and the model passed on, goes to it as it is and comes back with `~`. So
// before such a path is held against what the program says, the program is asked how it writes it.

import { flat, onWindows, samePath, within } from "./paths.js";

/** How many places are asked about at most, until one tells which folder `~` is. */
const TRIES = 8;
export const folded = (path) => /^~(?:[\\/]|$)/.test(path);

/** A path with every separator once, as the program reads it: models escape them twice (`C:\\Users`). */
const single = (path) => (onWindows(path) ? path.replace(/^\\\\\?\\(?=[A-Za-z]:)/, "").replaceAll("/", "\\").replace(/(?!^)\\+/g, "\\") : path.replace(/\/+/g, "/"));

/** The folder that `written` calls `~`, when `path` is the same place in full; else null. */
function homeOf(path, written) {
  const win = onWindows(path);
  const [all, rest] = [path, written.slice(1)].map((x) => x.replace(win ? /[\\/]+$/ : /\/+$/, ""));
  return flat(all, win).endsWith(flat(rest, win)) ? all.slice(0, all.length - rest.length) : null;
}

/** `paths` as the program writes them, where they are held against `theirs`, paths of its own. `sure`: false when
 *  it couldn't be asked about one of them (its scan is closed), so that one not found there may be there all the same. */
export async function asWritten(paths, theirs, scan_id) {
  const all = paths.map(single);
  const open = all.filter((p) => !folded(p) && !theirs.some((x) => samePath(p, x)));
  if (!open.length || !theirs.some(folded)) return { paths: all, sure: true };
  const named = new Map(); // what it was asked about → as it writes that
  let home = null;
  for (const path of open.slice(0, TRIES)) {
    const said = (await sk.tools.call("describe", { scan_id, path, top: 1 }).catch(() => null))?.path;
    if (typeof said !== "string") continue;
    named.set(path, said);
    if ((home = folded(said) ? homeOf(path, said) : null)) break;
  }
  const own = (p) => (samePath(p, home) ? "~" : within(p, home) ? `~${p.slice(home.length)}` : p);
  return { paths: all.map((p) => named.get(p) ?? (home ? own(p) : p)), sure: !!home || open.every((p) => named.has(p)) };
}
