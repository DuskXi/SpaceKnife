import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, session: {}, WebContentsView: class {} }));

import { createSocket, Socket } from "node:dgram";
import { EventEmitter } from "node:events";
import { connect, createServer } from "node:net";

import { Bait, grownBy, httpOf, Keys, keptIn, leastOf, mayRequest, placeOf, resolverRules } from "./pluginView";
import { picked, REFUSED } from "../shared/ports";
import { Rate } from "../shared/rate";

/** A window with its own page and a plugin's, as Chromium has them: one of the two has the keyboard, or
 *  none; `focus()` works in the active window. */
function bench() {
  let has: unknown = null;
  let active = true;
  let minimized = false;
  let asked = 0;
  const page = () => {
    const p = Object.assign(new EventEmitter(), { isFocused: () => has === p, isDestroyed: () => false, focus: vi.fn(() => ((has = p), p.emit("focus"))) });
    return p;
  };
  const [main, plugin] = [page(), page()];
  let there: ReturnType<typeof page> | null = plugin;
  const win = Object.assign(new EventEmitter(), { webContents: main, isDestroyed: () => false, isFocused: () => active, isMinimized: () => minimized });
  let inSight = true;
  const keys = new Keys(() => win as never, () => (there ? { page: there as never, inSight } : null));
  keys.watch(win as never, plugin as never);
  return {
    main, plugin, keys,
    who: () => (has === main ? "main" : has === plugin ? "plugin" : "nobody"),
    leave: () => ((active = false), (has = null), win.emit("blur")),
    /** as Chromium does it: whoever had it loses it before the window says so; `stray`: the window's own
     *  page gets it for a moment */
    minimize: (stray = false) => {
      minimized = true;
      has = null;
      if (stray) main.focus();
      active = false;
      win.emit("minimize");
      win.emit("blur");
      asked = plugin.focus.mock.calls.length + main.focus.mock.calls.length;
    },
    restore: (stray = false) => {
      minimized = false;
      win.emit("restore");
      win.emit("focus"); // it isn't active yet
      expect(plugin.focus.mock.calls.length + main.focus.mock.calls.length).toBe(asked);
      active = true;
      if (stray) main.focus();
      win.emit("focus");
      win.emit("focus");
    },
    /** `gives`: whom Chromium gives it by itself */
    back: (gives?: typeof main) => ((active = true), gives && ((has = gives), gives.emit("focus")), win.emit("focus")),
    sight: (now: boolean) => ((inSight = now), now && keys.inSight()),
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
      b.minimize();
      b.restore(); // Chromium gives it nobody
      expect(b.who()).toBe(p);
      for (const [going, coming] of [[true, false], [false, true], [true, true]]) {
        b.minimize(going);
        b.restore(coming);
        expect(b.who(), `${p} ${going} ${coming}`).toBe(p);
      }
    }
  });

  it("is with the page that is clicked, though the window says meanwhile that it was left", () => {
    for (const p of ["plugin", "main"] as const) {
      const b = bench();
      b[p === "main" ? "plugin" : "main"].focus();
      b.leave(); // (X11)
      b.back(b[p]);
      expect(b.who()).toBe(p);
      b.leave();
      b.back();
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

  it("goes to the plugin's page when that is in sight, though the user went there a moment before", () => {
    const b = bench();
    b.main.focus();
    b.sight(false); // (hidden while a password is typed)
    b.main.focus.mockClear();
    b.keys.give(true);
    expect(b.main.focus).not.toHaveBeenCalled();
    b.sight(true);
    expect(b.who()).toBe("plugin");
    // the user is at something of the window's meanwhile: it stays there
    b.sight(false);
    b.main.focus();
    b.sight(true);
    expect(b.who()).toBe("main");
    // so it does where it had the keyboard all the time: nothing says then that it gets it
    const c = bench();
    c.plugin.focus();
    c.minimize();
    c.sight(false);
    c.restore(true);
    expect(c.who()).toBe("main");
    c.sight(true);
    expect(c.who()).toBe("main");
    c.leave();
    c.back();
    expect(c.who()).toBe("main");
    // a page that comes into sight long after the user wanted to go there
    const d = bench();
    d.main.focus();
    d.sight(false);
    vi.useFakeTimers();
    d.keys.give(true);
    vi.advanceTimersByTime(1500);
    d.sight(true);
    vi.useRealTimers();
    expect(d.who()).toBe("main");
    // put away while they are elsewhere
    b.plugin.focus();
    b.leave();
    b.sight(false);
    b.back();
    expect(b.who()).toBe("main");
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

/** Those of `ports` that can be had, for TCP and for UDP: Windows keeps ranges of either for itself. */
async function free(ports: number[]): Promise<number[]> {
  const tcp = (port: number) => new Promise<boolean>((ok) => { const s = createServer().once("error", () => ok(false)).listen(port, "127.0.0.1", () => s.close(() => ok(true))); });
  const udp = (port: number) => new Promise<boolean>((ok) => { const s = createSocket("udp4").once("error", () => ok(false)).bind(port, "127.0.0.1", () => s.close(() => ok(true))); });
  const out: number[] = [];
  for (const port of ports) if ((await tcp(port)) && (await udp(port))) out.push(port);
  return out;
}
/** One that the system picks for the walls to be tried with, and that is free for both. */
async function spare(): Promise<number> {
  for (let n = 0; n < 50; n++) {
    const bait = await Bait.open([]);
    const port = Number(bait.ports.split("-")[0]);
    bait.close();
    if ((await free([port])).length) return port;
  }
  throw new Error("no port that is free for TCP and UDP");
}

describe("what other processes hold for a page", () => {
  it("counts since the least it was, and all of a process that was started anew", () => {
    const at = (main: number, kb: number, pid = 7) => ({ main, gpu: { pid, kb } });
    const seen = [at(100, 300), at(90, 250), at(95, 900), at(400, 260), at(400, 80, 8), at(400, 500, 8)];
    let was = seen[0]!;
    const grown = seen.map((now) => ((was = leastOf(was, now)), grownBy(was, now)));
    expect(grown).toEqual([0, 0, 655, 320, 390, 810]);
  });
});

describe("what the walls are tried with", () => {
  it("isn't at a port that Chromium refuses by itself", async () => {
    const closed: number[] = [];
    const asked: number[] = [];
    const open = async (port: number) => (asked.push(port), port || 40000);
    const got = await picked([6000, 6666], open, (p) => p, (p) => void closed.push(p));
    expect([got, asked, closed]).toEqual([40000, [6000, 6666, 0], [6000, 6666]]);
    // there is an end to it, and all are given back then
    closed.length = 0;
    await expect(picked([], async () => 6667, (p) => p, (p) => void closed.push(p))).rejects.toThrow("refuse");
    expect(closed.length).toBe(32);
    // with real ones: the first that isn't refused, for both
    const good = await spare();
    const bait = await Bait.open([...(await free(REFUSED)).slice(0, 2), good]);
    const ports = bait.ports.split("-").map(Number);
    expect(ports).toEqual([good, good]);
    // the program itself has reached it, which doesn't count: a plugin is opened then
    expect(bait.touched).toBe(false);
    bait.close();
  });

  it("sees either of the two that a page reaches, and not the program that tried them", async () => {
    for (const which of ["tcp", "udp"]) {
      const bait = await Bait.open([]);
      const [tcp, udp] = bait.ports.split("-").map(Number) as [number, number];
      expect(bait.touched).toBe(false);
      const s = createSocket("udp4");
      if (which === "tcp") connect(tcp, "127.0.0.1").on("error", () => undefined);
      else s.send("1", udp, "127.0.0.1");
      await vi.waitFor(() => expect(bait.touched, which).toBe(true));
      s.close();
      bait.close();
    }
  });

  it("is something that arrives when there are no walls, or they were not tried", async () => {
    const deaf = vi.spyOn(Socket.prototype, "send").mockImplementation(() => undefined as never);
    await expect(Bait.open([])).rejects.toThrow("can't be tried");
    deaf.mockRestore();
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
