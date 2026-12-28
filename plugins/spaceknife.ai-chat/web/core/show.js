// What passes between the model and the program's `show` (docs/plugins.md, section 5.2). The program's
// answer says where the user is, which is theirs to send or not (ui/composer.js); and the note a model
// gives is shown over the map, away from the marks that say what SpaceKnife itself thinks (doubt.js).

import { CLEANING } from "./doubt.js";
import { t } from "./i18n.js";
import { samePath } from "./paths.js";

/** How often a model may change the view while it answers one question, whatever it asks for. */
export const VIEWS_PER_ANSWER = 4;

/** The arguments as the program gets them. A note about what can go says nothing of the kind there: that
 *  belongs in the answer, where SpaceKnife's own opinion stands beside it. */
export const spoken = (args) => (typeof args.note === "string" && CLEANING.test(args.note) ? { ...args, note: t("看对话里的说明") } : args);

/** What the model hears of the program's answer. Of where the user is, only what went along with the
 *  question anyway (`view`), and what the model itself just asked for; nothing that is new here. */
export function heard(said, args, view) {
  const now = said.on_screen ?? {};
  const done = said.done ?? [];
  const same = (a, b) => !!a && !!b && typeof b === "string" && samePath(a, b);
  const { visual, colors, depth } = now;
  const on_screen = { visual, colors, depth };
  // (after "place" the folder is the one around what it named)
  const went = done.includes("path") || done.includes("place");
  if (now.scan_id && (now.scan_id === args.scan_id || now.scan_id === view?.scan_id)) on_screen.scan_id = now.scan_id;
  if (now.folder && (went || same(now.folder, view?.folder))) on_screen.folder = now.folder;
  if (now.selected && ((done.includes("path") && same(now.selected, args.path)) || same(now.selected, view?.selected))) on_screen.selected = now.selected;
  if (now.filter && ((done.includes("filter") && now.filter === String(args.filter).trim()) || now.filter === view?.filter)) on_screen.filter = now.filter;
  const not_done = (said.not_done ?? []).map(({ what, why }) => ({ what, why }));
  if (spoken(args) !== args) not_done.push({ what: "note", why: "What can be deleted is said only in the conversation, where SpaceKnife's own opinion stands beside it. The user was pointed there instead: say it in your answer." });
  return { done: [...done], not_done, on_screen };
}
