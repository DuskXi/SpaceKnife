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

/** Whether the first of two folders, both around a third, is the outer one. (The user's own folder, `~`, lies in
 *  what isn't written with it.) */
export function isOuter(a, b) {
  const [inHome, other] = [a, b].map((path) => path.split(separator(path))[0] === "~");
  return inHome === other ? a.length < b.length : other;
}

/** Whether two names are the same to the tools that use them, in a place: where `/` separates folders,
 *  `Obj` is not `obj`. */
export const isSame = (a, b, path) => a === b || (separator(path) === "\\" && a.toLowerCase() === b.toLowerCase());

/** Whether an item is called so. `*` is any text, at the start of a name at least a letter; a name that ends in
 *  `/` is a folder's only. `path`: where that is, which says whether `Bin` is `bin`. */
export function fits({ name, dir }, wanted, path) {
  const folder = wanted.endsWith("/");
  const [start, end] = (folder ? wanted.slice(0, -1) : wanted).split("*");
  if (folder && !dir) return false;
  if (end === undefined) return isSame(name, start, path);
  return name.length >= start.length + end.length + (start ? 0 : 1) && isSame(name.slice(0, start.length), start, path) && isSame(name.slice(name.length - end.length), end, path);
}

const HOME = String.raw`(?:~|[A-Za-z]:\\Users\\[^\\]+|\/(?:home|Users)\/[^/]+|\/root)`;

/** A drive, a user's own folder, or what holds those: never a project, whatever lies in it. */
export const isTooHigh = (path) => new RegExp(String.raw`^(?:[A-Za-z]:|[A-Za-z]:\\Users|\/(?:home|Users)|${HOME}|)[\\/]?$`, "i").test(path);

const INSTALLED = new RegExp(
  [
    String.raw`^[A-Za-z]:\\(?:Program Files(?: \(x86\))?|ProgramData|Windows)\\`,
    String.raw`^\/(?:usr|opt|snap|nix|Applications|System|Library)\/`,
    // a program of macOS is a folder, X.app with Contents in it, and works wherever it was put
    String.raw`[^\\/]\.app[\\/]Contents[\\/]`,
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
