// Draws. It is told what to show, and only talks to the picture beside the page.
// 只管画。显示什么由别处告诉它，它自己只和旁边那张图打交道。

import type { Found, Match } from "@spaceknife/plugin";
import { isDenied, LARGE, oldAndLarge, type OpenScan } from "./files";
import type { Texts } from "./texts";

const app = document.getElementById("app")!;

/** The classes with `sk-` and the variables with `--sk-` come from SpaceKnife's own style, which every
 *  plugin has. `children` go in as text, never as HTML: anybody can call a file `<img src=x onerror=…>`.
 *  sk- 开头的类、--sk- 开头的变量都来自 SpaceKnife 自带的样式，每个插件都有。
 *  children 只当文字放进去，不当 HTML：谁都可以把文件起名叫 <img src=x onerror=…>。 */
function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...children: (Node | string)[]) {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...children);
  return made;
}

export function showMessage(text: string, className = "") {
  app.replaceChildren(element("p", `sk-empty ${className}`, text));
}

export function showFiles(found: Found, scan: OpenScan, age: string, texts: Texts) {
  const period = texts.periods[age] ?? age;
  // `sk-path` cuts a path that is too long at its beginning, so that its end can be read. It needs the
  // `<bdi>` inside, or slashes end up in the wrong place.
  // 路径太长时，sk-path 会从开头截短，留住结尾。里面要有这层 <bdi>，不然斜杠会跑到别的位置。
  const folder = element("p", "sk-path sk-muted", element("bdi", "", scan.folder));
  if (!found.results.length) return app.replaceChildren(folder, element("p", "sk-empty", texts.nothing(LARGE, period)));

  const summary = element("p", "", texts.found(found.matching_files, LARGE, period, found.matching_size_on_disk_text));
  const only = element("button", "sk-button", texts.showOnlyThese);
  // SpaceKnife puts a way back above the picture by itself.
  // 怎么换回来，SpaceKnife 自己会写在图的上方。
  only.onclick = () => sk.view.show({ scan_id: scan.scan_id, filter: oldAndLarge(age) }).catch((error) => tell(error, texts));

  const rows = found.results.map((file) => element("li", "", row(file, found, scan, texts)));
  const more = found.more ? [element("p", "sk-muted", texts.onlyTheLargest(rows.length))] : [];
  app.replaceChildren(folder, summary, only, element("ol", "sk-list", ...rows), ...more, element("p", "sk-muted", texts.notUnused));
}

function row(file: Match, found: Found, scan: OpenScan, texts: Texts) {
  const share = file.size_on_disk / found.matching_size_on_disk;
  const bar = element("i", "sk-bar");
  bar.style.setProperty("--sk-value", String(share));
  bar.style.setProperty("--sk-color", COLOR);

  const changed = file.modified ? texts.changed(new Date(file.modified)) : "";
  const button = element(
    "button",
    "file",
    element("span", "line", element("b", "", file.name), element("span", "", file.size_on_disk_text)),
    bar,
    element("span", "line sk-muted", element("span", "", changed), element("span", "", `${Math.round(share * 100)}%`)),
  );
  button.title = file.path;

  const where = { scan_id: scan.scan_id, path: file.path };
  button.onclick = () => sk.view.reveal(where).catch((error) => tell(error, texts));
  // Only a help for the eye: when it doesn't work, the user need not hear of it.
  // 只是帮眼睛找一下，没亮起来不用打扰用户。
  button.onpointerenter = () => sk.view.hover({ scan_id: scan.scan_id, paths: [file.path] }).catch(console.error);
  button.onpointerleave = () => sk.view.hover(null).catch(console.error);
  return button;
}

/** A colour that SpaceKnife's style has for charts: it is right on light and on dark.
 *  SpaceKnife 的样式里给图表用的颜色，深色浅色下都合适。 */
const COLOR = "var(--sk-chart-1)";

/** The user has pressed something and nothing happened: say so.
 *  用户按了却没有动静，要说一声。 */
function tell(error: unknown, texts: Texts) {
  console.error(error);
  sk.toast(isDenied(error) ? texts.mayNotChangeView : texts.tryAgain).catch(console.error);
}
