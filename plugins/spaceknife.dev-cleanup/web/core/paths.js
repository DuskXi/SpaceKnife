// Paths as the tools write them: `C:\src\app`, `/home/lenny/app`, and `~\app` or `~/app` when the user's
// own folder is written as `~` (docs/plugins.md, section 15, 5).

/** What a path's folders are separated by. Its start says so: on Linux and macOS a `\` is a letter of a
 *  name like any other. */
export const separator = (path) => (/^([A-Za-z]:|~\\|\\\\)/.test(path) ? "\\" : "/");

const trimmed = (path) => {
  const s = separator(path);
  let end = path.length;
  while (end > 0 && path[end - 1] === s) end--;
  return path.slice(0, end);
};

export const nameOf = (path) => trimmed(path).split(separator(path)).at(-1) || path;

/** The folder a path is in; null above a drive, `/` or `~`. */
export function parentOf(path) {
  const cut = trimmed(path).lastIndexOf(separator(path));
  if (cut < 0) return null;
  // (the separator stays on a drive and on `/`)
  return cut === 0 || /^[A-Za-z]:$/.test(path.slice(0, cut)) ? path.slice(0, cut + 1) : path.slice(0, cut);
}

const under = (folder, path) => (folder.endsWith(separator(path)) ? folder : folder + separator(path));
export const isInside = (path, folder) => path !== folder && path.startsWith(under(folder, path));
export const relative = (path, folder) => (isInside(path, folder) ? path.slice(under(folder, path).length) : path);
/** The same with `/` between folders, to be read: `apps/web`. */
export const way = (path, folder) => relative(path, folder).split(separator(path)).join("/");

/** Whether two names are the same to the tools that use them, in a place: where `/` separates folders,
 *  `Obj` is not `obj`. */
export const isSame = (a, b, path) => a === b || (separator(path) === "\\" && a.toLowerCase() === b.toLowerCase());

const HOME = String.raw`(?:~|[A-Za-z]:\\Users\\[^\\]+|\/(?:home|Users)\/[^/]+|\/root)`;

/** A drive, a user's own folder, or what holds those: never a project, whatever lies in it. */
export const isTooHigh = (path) => new RegExp(String.raw`^(?:[A-Za-z]:|[A-Za-z]:\\Users|\/(?:home|Users)|${HOME}|)[\\/]?$`, "i").test(path);

const INSTALLED = new RegExp(
  [
    String.raw`^[A-Za-z]:\\(?:Program Files(?: \(x86\))?|ProgramData|Windows)\\`,
    String.raw`^\/(?:usr|opt|snap|nix|Applications|System|Library)\/`,
    // where programs keep what is theirs, their plugins with it, for each user
    String.raw`[\\/](?:AppData|Library[\\/]Application Support|\.local[\\/]share|\.config)[\\/]`,
    String.raw`[\\/]\.[^\\/]+[\\/]extensions[\\/]`,
    // (a folder with a dot right in the user's own: ~/.pyenv, ~/.oh-my-zsh)
    String.raw`^${HOME}[\\/]\.[^\\/]+[\\/]`,
  ].join("|"),
  "i",
);
/** Where installed programs live, and their plugins: what lies there is part of them, not something the
 *  user is developing. */
export const isInstalled = (path) => INSTALLED.test(path);

/** Text for a regular expression in a query, taken letter by letter: no name can mean something else there. */
export const pattern = (text) => text.replace(/[^\p{L}\p{N}_-]/gu, (c) => (c < "\x80" ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : `\\x{${c.codePointAt(0).toString(16)}}`));

/** One condition for all of some names; `*` in one is any text. The program reads the names of a scan once
 *  for each such condition and remembers the last few: every name on its own would be read each time. */
export const named = (names) => `regex:"^(?:${[...new Set(names)].map((n) => n.split("*").map(pattern).join(".*")).join("|")})$"`;

/** (The search doesn't know a `~`: what follows it has to do.) */
const folderPattern = (f) => pattern(under(f.replace(/^~/, ""), f));
/** What the paths of everything in one of some folders match, in one condition; `more`: what follows in
 *  them. The program reads every path of the scan for it, each time. */
export const insideAny = (folders, more = "") => `regex:path:"(?:${folders.map(folderPattern).join("|")})${more}"`;

/** A query may have 8192 characters: this leaves room for the rest of the longest. */
const ROOM = 6000;
/** Folders in groups, each of which fits into one insideAny(). */
export function inGroups(folders) {
  const groups = [];
  let left = 0;
  for (const f of folders) {
    const n = folderPattern(f).length + 1;
    if (n > left) groups.push([]), (left = ROOM);
    groups.at(-1).push(f);
    left -= n;
  }
  return groups;
}
