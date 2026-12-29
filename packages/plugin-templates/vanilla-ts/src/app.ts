import type { Item } from "@spaceknife/plugin";
import { largest, problem, type Scan, share } from "./largest";
import { texts } from "./texts";

/** An element, with its class and what is in it. Texts stay texts: a file can be called `<img …>`. */
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (Node | string)[]) {
  const e = document.createElement(tag);
  e.className = className;
  e.append(...children);
  return e;
}

function row(item: Item, all: Item[], scan: Scan) {
  const bar = element("i", "sk-bar");
  bar.style.setProperty("--sk-value", String(share(item, all)));
  bar.style.setProperty("--sk-color", "var(--sk-chart-1)");
  const button = element("button", "item", element("span", "", element("b", "", item.name), ` ${item.size_on_disk_text}`), bar);
  button.onclick = () => sk.view.reveal({ scan_id: scan.scan_id, path: item.path });
  return button;
}

/** Shows the plugin in `root`; what it answers ends that. */
export function show(root: HTMLElement) {
  let stop = new AbortController();
  let shown = "";
  // comes at once, and again whenever the user goes to another folder, or changes the theme or language
  return sk.on("context", async ({ scan, language }) => {
    const now = JSON.stringify([scan?.scan_id, scan?.folder, language]);
    if (now === shown) return;
    shown = now;
    stop.abort(); // the user has gone on: nobody waits for the last answer any more
    const { signal } = (stop = new AbortController());
    const t = texts(language);
    if (!scan) return root.replaceChildren(element("p", "sk-empty", t.none));
    try {
      const items = await largest(scan, signal);
      root.replaceChildren(...(items.length ? items.map((item) => row(item, items, scan)) : [element("p", "sk-empty", t.empty)]));
    } catch (error) {
      if (!signal.aborted) root.replaceChildren(element("p", "sk-note sk-warning", t[problem(error)]));
    }
  });
}
