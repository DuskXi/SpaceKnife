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

/** Text for a query, taken letter by letter: no name can mean something else there
 *  (docs/filter-syntax-everything.md, section 3.3). */
export const literal = (text, sep) => text.replace(/[^\p{L}\p{N}._-]/gu, (c) => (c === sep ? c : `&#${c.codePointAt(0)}:`));

/** The same for a regular expression in a query. */
export const pattern = (text) => text.replace(/[^\p{L}\p{N}_-]/gu, (c) => `\\x{${c.codePointAt(0).toString(16)}}`);

/** What the paths of everything in one of some folders match, in one condition. */
export const insideAny = (folders) => `regex:path:"(?:${folders.map((f) => pattern(under(f.replace(/^~/, ""), f))).join("|")})"`;

/** What the paths of everything in a folder have in them, for a query: all of the folder's own path, but
 *  for a `~`, which the search doesn't know. */
export const insideOf = (folder) => literal(under(folder.replace(/^~/, ""), folder), separator(folder));
