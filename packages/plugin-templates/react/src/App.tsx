import type { Context, Item } from "@spaceknife/plugin";
import { type CSSProperties, useEffect, useState } from "react";
import { largest, problem, share } from "./largest";
import { texts } from "./texts";

/** Comes at once, and again whenever the user goes to another folder, or changes the theme or language. */
function useSpaceKnife() {
  const [context, setContext] = useState<Context>();
  useEffect(() => sk.on("context", setContext), []);
  return context;
}

export function App() {
  const context = useSpaceKnife();
  const t = texts(context?.language);
  const scan = context?.scan;
  const [items, setItems] = useState<Item[]>();
  const [wrong, setWrong] = useState<"denied" | "failed">();

  useEffect(() => {
    setItems(undefined);
    setWrong(undefined);
    if (!scan) return;
    const stop = new AbortController();
    largest(scan, stop.signal).then(setItems, (error) => stop.signal.aborted || setWrong(problem(error)));
    return () => stop.abort(); // the user has gone on: nobody waits for this answer any more
  }, [scan?.scan_id, scan?.folder]);

  if (wrong) return <p className="sk-note sk-warning">{t[wrong]}</p>;
  if (context && !scan) return <p className="sk-empty">{t.none}</p>;
  if (!scan || !items) return null;
  if (!items.length) return <p className="sk-empty">{t.empty}</p>;
  return items.map((item) => (
    <button key={item.path} className="item" onClick={() => sk.view.reveal({ scan_id: scan.scan_id, path: item.path })}>
      <span>
        <b>{item.name}</b> {item.size_on_disk_text}
      </span>
      <i className="sk-bar" style={{ "--sk-value": share(item, items), "--sk-color": "var(--sk-chart-1)" } as CSSProperties} />
    </button>
  ));
}
