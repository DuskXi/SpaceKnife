// Paths as the tools write them: `C:\src\app`, `/home/lenny/app`, and `~\app` when the user's own
// folder is written as `~` (docs/plugins.md, section 15, 5).

export const separator = (path) => (path.includes("\\") || /^[A-Za-z]:/.test(path) ? "\\" : "/");

export const nameOf = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;

/** The folder a path is in; null above a drive, `/` or `~`. */
export function parentOf(path) {
  const cut = path.replace(/[\\/]+$/, "").match(/^(.*[\\/])[^\\/]+$/)?.[1];
  if (!cut) return null;
  return /^([A-Za-z]:[\\/]|[\\/])$/.test(cut) ? cut : cut.slice(0, -1);
}

const under = (folder) => (/[\\/]$/.test(folder) ? folder : folder + separator(folder));
export const isInside = (path, folder) => path !== folder && path.startsWith(under(folder));
export const relative = (path, folder) => (path.startsWith(under(folder)) ? path.slice(under(folder).length) : path);

/** A drive, a user's own folder, or what holds those: never a project, whatever lies in it. */
export const isTooHigh = (path) => /^([A-Za-z]:|~|[A-Za-z]:[\\/]Users([\\/][^\\/]+)?|\/(home|Users)(\/[^/]+)?|\/root|)[\\/]?$/i.test(path);

/** Where installed programs live: what lies there is part of them, not something being developed. */
export const isInstalled = (path) => /^[A-Za-z]:\\(Program Files( \(x86\))?|ProgramData|Windows)\\|\\AppData\\Local\\Programs\\|^\/(usr|opt|snap|nix|Applications|System|Library)\//i.test(path);

/** Text for a query, taken letter by letter: no name can mean something else there
 *  (docs/filter-syntax-everything.md, section 3.3). */
export const literal = (text) => text.replace(/[^\p{L}\p{N}\\/._-]/gu, (c) => `&#${c.codePointAt(0)}:`);

/** What the paths of everything in a folder have in them, for a query limited to `within`: only the
 *  way from there on, since the start of a path may be written as `~`. */
export function insideOf(folder, within) {
  const s = separator(folder);
  const from = folder === within ? nameOf(folder) : isTooHigh(within) ? relative(folder, within) : `${nameOf(within)}${s}${relative(folder, within)}`;
  return literal(`${s}${from}${s}`);
}
