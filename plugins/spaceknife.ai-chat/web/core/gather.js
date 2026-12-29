// For a model that can't call tools: what the program looks up itself, before the question is sent.
// Always the same few things, about the place the user is at; short lines rather than JSON, which
// costs half the room.

import { said } from "./quotes.js";
import { guess } from "./tokens.js";

/** Names as JSON strings: one with a line break in it (Linux and macOS allow that) stays one line. */
const q = (text) => JSON.stringify(text ?? "");
const line = (i) => `- ${i.size_on_disk_text}  ${q(i.path ?? i.name)}${i.files != null && i.kind === "dir" ? `  (${i.files} files)` : ""}${i.modified ? `  changed ${String(i.modified).slice(0, 10)}` : ""}`;

/** How many of the attached items are looked up one by one. */
const QUOTED = 8;

/** The text for the message, within `room` tokens; "" when no scan is open. `seen(name, args, said)`:
 *  hears every answer whole. */
export async function gather(view, room, { quotes, signal, seen } = {}) {
  const ask = async (name, args, scan_id = view?.scan_id) => {
    try {
      const said = await sk.tools.call(name, { scan_id, ...args }, { signal });
      seen?.(name, { scan_id, ...args }, said);
      return said;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      return { error: e.message };
    }
  };
  const parts = [];
  // what they put into the question comes first, and is all there is when their place doesn't go along
  for (const x of (quotes?.items ?? []).slice(0, QUOTED)) {
    // (what has no path of its own is said as it came; of a kind of files, the largest)
    if (!x.path || x.kind === "view") parts.push(`Attached: ${JSON.stringify(said({ items: [x], total: 1 }).attached[0])}`);
    if (x.kind === "class") {
      const f = await ask("find", { path: x.in, query: `:class:${x.class}`, limit: 10 }, x.scan_id);
      if (f.results?.length) parts.push(`Largest of them:\n${f.results.map(line).join("\n")}`);
    }
    if (!x.path) continue;
    const i = await ask("describe", { path: x.path, top: 5 }, x.scan_id);
    if (i.error) parts.push(`Attached: ${q(x.path)}: could not be read: ${q(i.error)}`);
    else parts.push(`Attached: ${q(i.path)}: ${i.size_on_disk_text} on disk, ${i.kind === "dir" ? `${i.files} files, ${i.folders} folders` : "a file"}${i.modified ? `, changed ${String(i.modified).slice(0, 10)}` : ""}${i.about && !i.about.from_extension_pack ? `; what SpaceKnife knows about it: ${JSON.stringify(i.about)}` : ""}${i.largest_files?.length && i.kind === "dir" ? `\nLargest files in it:\n${i.largest_files.map(line).join("\n")}` : ""}`);
  }
  if (!view?.scan_id) return cut(parts, room);
  const place = view.selected || view.folder || undefined;
  const [what, inside, clean] = [
    await ask("describe", { path: place, top: 15 }),
    await ask("list_children", { path: place, limit: 40 }),
    await ask("cleanup_candidates", { path: view.folder || undefined, limit: 20 }),
  ];
  if (what.error) parts.push(`The place could not be read: ${q(what.error)}`);
  else {
    parts.push(`${view.selected ? "Selected" : "Folder"}: ${q(what.path)}: ${what.size_on_disk_text} on disk, ${what.kind === "dir" ? `${what.files} files, ${what.folders} folders` : "a file"}`);
    if (what.about) parts.push(`What SpaceKnife knows about it: ${JSON.stringify(what.about)}`);
    if (what.by_class?.length) parts.push(`By kind: ${what.by_class.slice(0, 10).map((c) => `${c.class} ${c.size_on_disk_text}`).join(", ")}`);
  }
  if (inside.items?.length) parts.push(`Largest in it (${inside.items.length} of ${inside.total}):\n${inside.items.map(line).join("\n")}`);
  if (what.largest_files?.length) parts.push(`Largest files below it:\n${what.largest_files.map(line).join("\n")}`);
  const known = (clean.candidates ?? []).filter((c) => !c.from_extension_pack);
  const claimed = (clean.candidates ?? []).filter((c) => c.from_extension_pack);
  if (known.length) {
    parts.push(`Folders SpaceKnife recognises (${known.length} shown; ${clean.count} in all, ${clean.size_on_disk_text}), by their name and place; its opinion: safe = it thinks the folder can be deleted as it is, tool = clean it with the app's own way, review = look first:\n${known
      .map((c) => `- ${c.size_on_disk_text}  ${q(c.path)}  ${q(c.what)} [${c.cleanup}]${c.command ? ` command: ${c.command}` : ""}`)
      .join("\n")}`);
  }
  if (claimed.length) {
    parts.push(`Folders an extension pack claims to know. SpaceKnife did not check this, and it may be wrong; say whose claim it is:\n${claimed.map((c) => `- ${c.size_on_disk_text}  ${q(c.path)}  ${q(c.what)} says the extension pack ${q(c.from_extension_pack)}`).join("\n")}`);
  }
  return cut(parts, room);
}

/** The parts as one text; whole lines from the end go first when it is too much. */
function cut(parts, room) {
  let text = parts.join("\n\n");
  let left = 0;
  while (guess(text) > room && text.includes("\n")) {
    text = text.slice(0, text.lastIndexOf("\n"));
    left++;
  }
  return left ? `${text}\n(${left} more lines left out)` : text;
}
