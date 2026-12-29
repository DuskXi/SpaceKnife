import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, session: {}, WebContentsView: class {} }));

import { EventEmitter } from "node:events";

import { httpOf, Keys, keptIn, mayRequest, placeOf, resolverRules } from "./pluginView";
import { Rate } from "../shared/rate";

/** A window with its own page and a plugin's, as Chromium has them: one of the two has the keyboard, or
 *  none; `focus()` works in the active window. */
function bench() {
  let has: unknown = null;
  let active = true;
  const page = () => {
    const p = Object.assign(new EventEmitter(), { isFocused: () => has === p, isDestroyed: () => false, focus: vi.fn(() => ((has = p), p.emit("focus"))) });
    return p;
  };
  const [main, plugin] = [page(), page()];
  let there: ReturnType<typeof page> | null = plugin;
  const win = Object.assign(new EventEmitter(), { webContents: main, isDestroyed: () => false, isFocused: () => active });
  const keys = new Keys(() => win as never, () => there as never);
  keys.watch(win as never, plugin as never);
  return {
    main, plugin, keys,
    who: () => (has === main ? "main" : has === plugin ? "plugin" : "nobody"),
    leave: () => ((active = false), (has = null)),
    /** `gives`: whom Chromium gives it by itself */
    back: (gives?: typeof main) => ((active = true), gives && ((has = gives), gives.emit("focus")), win.emit("focus")),
    gone: () => ((there = null), has === plugin && (has = null)),
  };
}

describe("the keyboard in a window with a plugin", () => {
  it("is where it was when the user comes back, also after the window was minimized", () => {
    for (const p of ["plugin", "main"] as const) {
      const b = bench();
      b[p].focus();
      b.leave();
      b.back(b[p]);
      expect(b.who()).toBe(p);
      b.leave();
      b.back(); // minimized: Chromium gives it nobody
      expect(b.who()).toBe(p);
    }
  });

  it("is the window's when the plugin's page has gone, at once or when the user is back", () => {
    const b = bench();
    b.plugin.focus();
    b.gone();
    b.keys.give(false);
    expect(b.who()).toBe("main");
    const c = bench();
    c.plugin.focus();
    c.leave();
    c.gone();
    c.keys.give(false);
    expect(c.main.focus).not.toHaveBeenCalled(); // that would bring the window to the front
    c.back();
    expect(c.who()).toBe("main");
  });

  it("goes to a question that came meanwhile, whoever Chromium gives it", () => {
    const b = bench();
    b.plugin.focus();
    b.leave();
    b.keys.give(false);
    expect(b.main.focus).not.toHaveBeenCalled();
    b.back(b.plugin);
    expect(b.who()).toBe("main");
    // and what the user does then holds
    b.plugin.focus();
    b.leave();
    b.back();
    expect(b.who()).toBe("plugin");
  });
});

describe("a plugin's view", () => {
  it("asks for its own files only", () => {
    const base = "skplugin://lenny.page.localhost/";
    for (const ok of [`${base}web/index.html`, `${base}_sk/v1.js`, "data:image/png;base64,AA", "blob:null/1"]) expect(mayRequest(ok, base)).toBe(true);
    for (const no of ["skplugin://lenny.other.localhost/a", "skplugin://lenny.page.localhost.evil.test/", "http://127.0.0.1:1/", "https://example.com/", "app://spaceknife/index.html", "file:///etc/passwd", "ws://127.0.0.1:1/v1"]) {
      expect(mayRequest(no, base), no).toBe(false);
    }
  });

  it("is stopped above 16 MB in a second", () => {
    const b = new Rate();
    expect(b.over(16 << 20, 1000)).toBe(false);
    expect(b.over(16 << 20, 2000)).toBe(false);
    expect(b.over(1, 2999)).toBe(true);
  });

  it("is stopped above 500 messages in a second, however short", () => {
    const b = new Rate();
    for (let i = 0; i < 500; i++) expect(b.over(0, 1000)).toBe(false);
    expect(b.over(0, 1999)).toBe(true);
    expect(b.over(0, 2000)).toBe(false);
  });

  it("knows from the process whether Linux keeps it in", () => {
    const status = (ids: string, filter: string) => `Name:\telectron\nNSpid:\t${ids}\nSeccomp:\t${filter}\nSeccomp_filters:\t2\n`;
    expect(keptIn(status("4711\t12", "2"))).toBe(true);
    expect(keptIn(status("4711", "2"))).toBe(false);
    expect(keptIn(status("4711\t12", "0"))).toBe(false);
    expect([keptIn(null), keptIn("Name:\tx\n")]).toEqual([null, null]);
  });

  it("resolves no names", () => {
    expect(resolverRules(false)).toBe("MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
    expect(httpOf("ws://127.0.0.1:4711/v1")).toBe("http://127.0.0.1:4711");
    expect(placeOf({ x: 1.4, y: 2.5, width: 0, height: 10.2 })).toEqual({ x: 1, y: 3, width: 1, height: 10 });
  });
});
