// The view a plugin runs in, in the Electron shell (docs/plugins.md, section 2.1): a WebContentsView
// with a session of its own (nothing kept), a sandboxed process, and a preload with one function
// that sends a text. It loads what the backend answers with, reaches no network, goes nowhere else
// and gets no permission.
//
// This decides nothing about what a plugin may do: it carries texts between the page and the
// backend (crates/sk-server/src/plugins/http.rs), places the view, and ends its process. One view
// at a time.

import { createSocket, type Socket } from "node:dgram";
import { readFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { app, session, WebContentsView, type BrowserWindow, type IpcMainEvent, type Session, type WebContents } from "electron";

import type { BackendInfo, ViewPlace } from "../../../desktop/app/shared/api";
import checkPage from "../../../../crates/sk-core/src/plugins/page/check.html?raw";
import { firstPorts, picked } from "../shared/ports";
import { Rate } from "../shared/rate";

export const PLUGIN_SCHEME = "skplugin";
/** The program's own page that tries the walls (check.html); no plugin has this host. */
const CHECK_URL = `${PLUGIN_SCHEME}://check.localhost/`;

/** What may wait on its way to the backend. */
const WAITING_BYTES = 32 << 20;
/** How long what keeps a page in may take to be in place, before the page is given up. */
const READY_WITHIN = 10_000;
/** What a plugin's process may take, with what the main process grew by, KB, and how often that is
 *  looked at. */
const MEMORY_KB = 1 << 20;
const LOOK_EVERY = 2000;

/** Names are resolved for the whole app or not at all, and a session's proxy doesn't cover DNS
 *  prefetching: nothing but this computer resolves in this app. The interface reaches only the
 *  backend on 127.0.0.1; what downloads is the backend. `dev`: Nuxt's dev server by its name. */
export const resolverRules = (dev: boolean): string => `MAP * ~NOTFOUND , EXCLUDE 127.0.0.1${dev ? " , EXCLUDE localhost" : ""}`;

/** Whether a request of a plugin's page may go on: its own files, and data it holds itself. */
export const mayRequest = (url: string, base: string): boolean => url.startsWith(base) || url.startsWith("data:") || url.startsWith("blob:");

/** http://127.0.0.1:<port> of the backend's WebSocket address. */
export const httpOf = (ws: string): string => ws.replace(/^ws/, "http").replace(/\/v1$/, "");

export const placeOf = (p: ViewPlace) => ({ x: Math.round(p.x), y: Math.round(p.y), width: Math.max(1, Math.round(p.width)), height: Math.max(1, Math.round(p.height)) });

/** Whether Chromium's sandbox is around a process, by what Linux says of it (`/proc/<pid>/status`):
 *  processes of its own to see, and a filter on its system calls. Without `--no-sandbox` it is
 *  there or the program doesn't start; null: can't be read. */
export function keptIn(status: string | null): boolean | null {
  const field = (name: string) => status?.match(new RegExp(`^${name}:\\s*(.*)$`, "m"))?.[1]?.trim();
  const [ids, filter] = [field("NSpid"), field("Seccomp")];
  if (ids === undefined || filter === undefined) return null;
  return ids.split(/\s+/).length > 1 && filter === "2";
}

const statusOf = (pid: number): string | null => {
  try {
    return readFileSync(`/proc/${pid}/status`, "utf8");
  } catch {
    return null;
  }
};

/** What the backend says about a view it opened. */
interface Opened {
  view: string;
  token: string;
  url: string;
  base: string;
}

type End = "closed" | "crashed" | "memory" | "flood" | "hung" | "failed" | "exposed";

/** The web view here did not keep a page off the network. */
class Exposed extends Error {}

/** A view in which the program's own page can try the walls. */
interface Tried {
  web: WebContentsView;
  /** while it does: called with what it says (check.html) */
  checked: ((what: unknown) => void) | null;
}

interface Shown extends Opened, Tried {
  http: string;
  channel: WebSocket;
  rate: Rate;
  /** what isn't in the page's own process, before the view */
  before: Beside;
  watch: NodeJS.Timeout;
  over: boolean;
  inSight: boolean;
}

/** How long it takes at most until a view that is no longer hidden is there. */
const PROMISE_MS = 1000;

/** Whose the keyboard is in the window: the plugin's page's, or the window's own. Chromium gives it back
 *  itself when the user comes from another window, but when the window was minimized meanwhile it gives
 *  it nobody, or the window's own page (review 43-02); and nobody has it once the view that had it is
 *  gone. */
export class Keys {
  private theirs = false;
  /** when it was said that the plugin's page gets it, while that wasn't in sight */
  private promised = 0;
  /** said while the user was in another window: it holds when they are back, whoever Chromium gives it */
  private owed = false;
  /** minimized, and not used again yet: the window's own page may get it on the way, and nobody meant
   *  that */
  private small = false;
  private readonly seen = new WeakSet<BrowserWindow>();

  constructor(
    private readonly window: () => BrowserWindow | null,
    /** the plugin's page, and whether it is in sight */
    private readonly plugin: () => { page: WebContents; inSight: boolean } | null,
  ) {}

  /** A plugin's page is made in the window. */
  watch(win: BrowserWindow, plugin: WebContents): void {
    this.theirs = false; // (the page before it had it)
    plugin.on("focus", () => this.got(true));
    if (this.seen.has(win)) return;
    this.seen.add(win);
    win.webContents.on("focus", () => this.got(false));
    win.on("minimize", () => (this.small = true));
    win.on("focus", () => this.back());
    // (that comes with it, a moment later; were it not to, this would go on as if minimized)
    win.on("restore", () => setTimeout(() => this.small && this.back(), 100));
  }

  /** At once, or when the user comes back to the window: never brings that to the front. */
  give(plugin: boolean): void {
    this.theirs = plugin;
    const win = this.window();
    if (!win || win.isDestroyed()) return;
    this.owed = !win.isFocused() || win.isMinimized();
    const later = plugin && !this.plugin()?.inSight;
    this.promised = later ? Date.now() : 0;
    if (!this.owed && !later) this.hand(win);
  }

  /** The plugin's page is in sight again: the user may have gone there a moment ago, while it wasn't yet
   *  (out of a password field, for which it is hidden). But where the window's own page has the keyboard
   *  it keeps it: it had it already when that was used, so that nothing said so here. */
  inSight(): void {
    const win = this.window();
    const now = Date.now() - this.promised < PROMISE_MS;
    this.promised = 0;
    if (!this.theirs || this.owed || this.small || !win || win.isDestroyed() || !win.isFocused()) return;
    if (now || !win.webContents.isFocused()) this.hand(win);
    else this.theirs = false;
  }

  private got(plugin: boolean): void {
    if (this.owed || (!plugin && (this.small || this.window()?.isMinimized()))) return;
    this.theirs = plugin;
  }

  private back(): void {
    const win = this.window();
    // (a window that is restored says so before it is active, and says it again then: a view that gets
    // the keyboard before that doesn't keep it)
    if (!win || win.isDestroyed() || !win.isFocused()) return;
    const nobody = !win.webContents.isFocused() && !this.plugin()?.page.isFocused();
    if (this.owed || this.small || nobody) this.hand(win);
    this.owed = this.small = false;
  }

  private hand(win: BrowserWindow): void {
    const p = this.theirs ? this.plugin() : null;
    const to = p?.inSight ? p.page : win.webContents;
    if (!to.isDestroyed() && !to.isFocused()) to.focus();
  }
}

/** A build that isn't packaged can be told to leave one of the walls out, or all of them, to see that
 *  tryWalls says so. */
function leaks(wall: "requests" | "webrtc"): boolean {
  const out = app.isPackaged ? undefined : process.env.SPACEKNIFE_PROBE_LEAK;
  return !!out && (out === wall || !["requests", "webrtc"].includes(out));
}

/** How long what is sent within this computer takes at most. */
const ARRIVES_MS = 1000;

/** Two ports of this computer where nothing may arrive from a plugin's page. Both are ones that Chromium
 *  would connect to if it could: one that it refuses by itself would say nothing about the walls. And
 *  what is sent there arrives, which the program tries first. */
export class Bait {
  /** The ports that something came from. */
  private from = { tcp: [] as (number | undefined)[], udp: [] as number[] };
  private constructor(
    private readonly tcp: Server,
    private readonly udp: Socket,
  ) {}

  static async open(first = firstPorts(app.isPackaged)): Promise<Bait> {
    const close = (s: { close(): unknown }) => void s.close();
    const at = (s: { address(): unknown }) => (s.address() as { port: number }).port;
    const listens = <S extends Server | Socket>(s: S, go: (done: () => void) => void) => new Promise<S>((ok, no) => (s.once("error", no), go(() => ok(s))));
    const tcp = await picked<Server>(first, (port) => { const s = createServer(); return listens(s, (ok) => s.listen(port, "127.0.0.1", ok)); }, at, close);
    const udp = await picked<Socket>(first, (port) => { const s = createSocket("udp4"); return listens(s, (ok) => s.bind(port, "127.0.0.1", ok)); }, at, close).catch((err: unknown) => (tcp.close(), Promise.reject(err)));
    const bait = new Bait(tcp, udp);
    tcp.on("connection", (c) => (bait.from.tcp.push(c.remotePort), c.on("error", () => undefined), c.destroy()));
    udp.on("message", (_m, from) => bait.from.udp.push(from.port));
    try {
      await bait.prove();
    } catch (err) {
      bait.close();
      throw err;
    }
    return bait;
  }

  /** Something from outside the walls arrives at both; else nothing could be told from what doesn't. */
  private async prove(): Promise<void> {
    const [tcp, udp] = this.ports.split("-").map(Number) as [number, number];
    let own: number | undefined; // (gone from the socket once the other end closes it)
    const c = connect(tcp, "127.0.0.1", () => (own = c.localPort)).on("error", () => undefined);
    const s = createSocket("udp4").on("error", () => undefined);
    let bound = false;
    s.bind(0, "127.0.0.1", () => ((bound = true), s.send("1", udp, "127.0.0.1")));
    try {
      const arrived = () => own !== undefined && this.from.tcp.includes(own) && bound && this.from.udp.includes(s.address().port);
      for (const end = Date.now() + ARRIVES_MS; !arrived(); await new Promise((ok) => setTimeout(ok, 5))) {
        if (Date.now() > end) throw new Error("what is sent within this computer doesn't arrive: the walls can't be tried");
      }
    } finally {
      c.destroy();
      s.close();
    }
    this.from = { tcp: [], udp: [] }; // (another program's as well: the page isn't there yet)
  }

  /** `tcp-udp`, for the page that tries them. */
  get ports(): string {
    return `${(this.tcp.address() as { port: number }).port}-${this.udp.address().port}`;
  }

  get touched(): boolean {
    return this.from.tcp.length + this.from.udp.length > 0;
  }

  close(): void {
    this.tcp.close();
    this.udp.close();
  }
}

export class PluginViews {
  private shown: Shown | null = null;
  private readonly keys = new Keys(
    () => this.window(),
    () => {
      const s = this.shown;
      return s && !s.web.webContents.isDestroyed() ? { page: s.web.webContents, inSight: s.inSight } : null;
    },
  );
  /** the walls were tried, and held: once is enough, the engine is this program's */
  private held = false;
  /** the view that tries them ahead, while nobody waits for it */
  private trial: Tried | null = null;
  private trials = 0;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly backend: () => BackendInfo | null,
    private readonly preload: string,
  ) {}

  /** Tells the backend whether the system keeps the pages in as well, for the plugins page to say
   *  where it doesn't: as this program was started, until there is a page to look at. */
  async prepare(there = !app.commandLine.hasSwitch("no-sandbox")): Promise<void> {
    const info = this.backend();
    if (info) await fetch(`${httpOf(info.url)}/sk/plugin-sandbox?there=${there}`, { method: "PUT", headers: { authorization: `Bearer ${info.token}` } }).catch(() => undefined);
  }

  /** Makes a plugin's view; its id, or why not (a text for the user). */
  async open(id: string, place: ViewPlace, background: string): Promise<{ view: string } | { error: string }> {
    const info = this.backend();
    const win = this.window();
    if (!info || !win) return { error: "the backend is not running" };
    const http = httpOf(info.url);
    const answer = await fetch(`${http}/sk/plugins/${encodeURIComponent(id)}`, { method: "POST", headers: { authorization: `Bearer ${info.token}` } });
    if (!answer.ok) return { error: await answer.text() };
    const o = (await answer.json()) as Opened;
    this.remove(); // the backend closed it: one view at a time
    try {
      await this.make(win, http, o, place, background);
      return { view: o.view };
    } catch (err) {
      console.error(`[plugin] ${id}: its view could not be made: ${String(err)}`);
      const how = err instanceof Exposed ? "exposed" : "failed";
      await this.end(o, http, how); // before the channel goes, which says "closed"
      this.remove(o.view);
      return { error: how }; // (the window has words for both)
    }
  }

  /** Tries the walls while the user is at something else, in a view made as a plugin's is, so that the
   *  first plugin they open doesn't have to wait for it. Nothing is lost when it fails, or a plugin is
   *  opened meanwhile: that is looked at then, as if this had not been. */
  async warm(place: ViewPlace): Promise<void> {
    const win = this.window();
    if (this.held || this.shown || this.trial || !win) return;
    const ses = session.fromPartition(`plugin-check-${this.trials++}`);
    const { web, state } = await this.view(ses, null);
    this.trial = state;
    try {
      win.contentView.addChildView(web);
      web.setBounds(placeOf(place));
      await within(READY_WITHIN, async () => {
        await this.takeFiles(web);
        await this.tryWalls(state);
      });
    } catch (err) {
      console.warn(`[plugin] the check ahead: ${String(err)}`);
    } finally {
      this.trial = null;
      this.window()?.contentView.removeChildView(web);
      if (!web.webContents.isDestroyed()) web.webContents.close({ waitForBeforeUnload: false });
    }
  }

  /** A view with everything that keeps a page in; `base`: where a plugin's own files are, null for none.
   *  The same for a plugin and for the check ahead of one. */
  private async view(ses: Session, base: string | null): Promise<{ web: WebContentsView; state: Tried }> {
    const tried: { state?: Tried } = {};
    await this.lock(ses, base, () => !!tried.state?.checked);
    const web = new WebContentsView({
      webPreferences: { session: ses, preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, spellcheck: false, devTools: false, focusOnNavigation: false },
    });
    const wc = web.webContents;
    const elsewhere = (url: string) => base === null || !url.startsWith(base);
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => elsewhere(e.url) && e.preventDefault());
    wc.on("will-frame-navigate", (e) => elsewhere(e.url) && e.preventDefault());
    wc.on("will-attach-webview", (e) => e.preventDefault());
    if (!leaks("webrtc")) wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    // Ctrl +/-, 0 and the like are the window's
    wc.setIgnoreMenuShortcuts(true);
    if (base === null) ses.protocol.handle(PLUGIN_SCHEME, (request) => checkAnswer(request.url, tried.state) ?? new Response(null, { status: 403 }));
    const state = (tried.state = { web, checked: null });
    return { web, state };
  }

  /** A plugin doesn't read files: file dialogs are taken from the page first (which takes a page to be
   *  there, and the domain switched on), and only then it is loaded. */
  private async takeFiles(web: WebContentsView): Promise<void> {
    const wc = web.webContents;
    await wc.loadURL("about:blank");
    wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Page.enable");
    await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true });
  }

  private async make(win: BrowserWindow, http: string, o: Opened, place: ViewPlace, background: string): Promise<void> {
    const auth = { authorization: `Bearer ${o.token}` };
    const ses = session.fromPartition(`plugin-${o.view}`); // no "persist:": in memory only
    const { web, state } = await this.view(ses, o.base);
    ses.protocol.handle(PLUGIN_SCHEME, async (request) => {
      const own = checkAnswer(request.url, state);
      if (own) return own;
      if (!request.url.startsWith(o.base)) return new Response(null, { status: 403 });
      const path = new URL(request.url).pathname;
      // status, headers (the policy) and body are the backend's
      const r = await fetch(`${http}/sk/plugins/${o.view}/files${path}`, { method: request.method === "HEAD" ? "HEAD" : request.method === "GET" ? "GET" : "OPTIONS", headers: auth });
      return new Response(r.body, { status: r.status, headers: r.headers });
    });
    const wc = web.webContents;
    wc.on("render-process-gone", () => {
      const told = this.shown?.view === o.view && !this.shown.over ? this.end(o, http, "crashed") : undefined;
      this.remove(o.view, told);
    });
    wc.on("preload-error", (_e, _path, err) => console.error(`[plugin] ${o.url}: preload: ${String(err)}`));
    wc.on("did-fail-load", (_e, code, what, url) => console.warn(`[plugin] ${url}: ${what} (${code})`));
    // undici's WebSocket takes headers, which the DOM's type doesn't know
    const channel = new WebSocket(`${http.replace(/^http/, "ws")}/sk/plugins/${o.view}/channel`, { headers: auth } as unknown as string[]);
    const shown: Shown = Object.assign(state, { ...o, http, channel, rate: new Rate(), before: beside(), over: false, inSight: true, watch: setInterval(() => this.look(), LOOK_EVERY) });
    this.shown = shown;
    await new Promise<void>((done, fail) => {
      channel.addEventListener("open", () => done(), { once: true });
      channel.addEventListener("error", () => fail(new Error("no channel to the backend")), { once: true });
    });
    channel.addEventListener("message", (e) => !wc.isDestroyed() && wc.send("plugin:text", String(e.data)));
    channel.addEventListener("close", () => this.remove(o.view)); // the view has to go
    this.keys.watch(win, wc);
    win.contentView.addChildView(web);
    web.setBackgroundColor(background);
    web.setBounds(placeOf(place));
    await within(READY_WITHIN, async () => {
      await this.takeFiles(web);
      if (!this.held) await this.tryWalls(shown);
    });
    // the page's own process, not what was asked for
    if (process.platform === "linux") void this.prepare(keptIn(statusOf(wc.getOSProcessId())) ?? undefined);
    void wc.loadURL(o.url).catch((err: unknown) => console.warn(`[plugin] ${o.url}: ${String(err)}`));
  }

  /** Shows the program's own page first, which tries to reach two ports of this computer: nothing
   *  may arrive there, nor may it find a way out by WebRTC. */
  private async tryWalls(s: Tried): Promise<void> {
    const bait = await Bait.open();
    let past = false;
    let sure = false;
    try {
      const done = new Promise<unknown>((ok) => (s.checked = (what) => (what === "webrtc" ? (past = true) : (what === "checked" || what === "unsure") && ok(what))));
      void s.web.webContents.loadURL(`${CHECK_URL}#${bait.ports}`).catch(() => undefined);
      sure = (await done) === "checked";
      await new Promise((ok) => setTimeout(ok, 200)); // what is still on its way
    } finally {
      s.checked = null;
      bait.close();
    }
    if (bait.touched) throw new Exposed("a page reached this computer's ports");
    if (past) throw new Exposed("a page could send by WebRTC");
    // (without a network there is nothing to try WebRTC with: the next plugin has it tried again)
    if (sure) this.held = true;
    else console.warn("[plugin] WebRTC could not be tried without a network");
  }

  /** What the session of a plugin may do: ask for its own files; and, while the walls are tried, for
   *  the page that does it. */
  private async lock(ses: Session, base: string | null, checks: () => boolean): Promise<void> {
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
    if (leaks("requests")) return;
    ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !(base !== null && mayRequest(d.url, base)) && !(d.url.startsWith(CHECK_URL) && checks()) }));
    await ses.setProxy({ proxyRules: "127.0.0.1:1", proxyBypassRules: "<-loopback>" });
  }

  /** A text the page posted (ipcMain): from the open view's own page only. */
  posted(e: IpcMainEvent, text: unknown): void {
    const t = this.trial;
    if (t && e.sender === t.web.webContents) {
      if (e.senderFrame === t.web.webContents.mainFrame) t.checked?.(text);
      return;
    }
    const s = this.shown;
    if (!s || s.over || typeof text !== "string" || e.sender !== s.web.webContents || e.senderFrame !== s.web.webContents.mainFrame) return;
    if (s.checked) return s.checked(text);
    if (s.rate.over(text.length) || s.channel.bufferedAmount > WAITING_BYTES) return this.stop(s, "flood");
    if (s.channel.readyState === WebSocket.OPEN) s.channel.send(text);
  }

  /** The page's preload stopped it: it posted more than the window can take. */
  flooded(e: IpcMainEvent): void {
    const s = this.shown;
    if (s && !s.over && e.sender === s.web.webContents) this.stop(s, "flood");
  }

  /** Ends the page's process now: closing the view waits behind the messages that are already here. */
  private stop(s: Shown, how: End): void {
    s.over = true;
    void this.end(s, s.http, how);
    s.web.webContents.forcefullyCrashRenderer();
  }

  close(view: unknown, hung: unknown): void {
    const s = this.shown;
    if (!s || s.view !== view) return;
    this.remove(s.view, this.end(s, s.http, hung === true ? "hung" : "closed"));
  }

  place(place: ViewPlace, visible: unknown): void {
    if (!this.shown) return;
    const again = visible === true && !this.shown.inSight;
    this.shown.inSight = visible === true;
    this.shown.web.setBounds(placeOf(place));
    this.shown.web.setVisible(visible === true);
    if (again) this.keys.inSight();
  }

  /** What the view shows, for the window's own page to put in its place while something lies over
   *  it. Not kept, not said to anyone else. */
  async picture(): Promise<string> {
    const wc = this.shown?.web.webContents;
    if (!wc || wc.isDestroyed()) return "";
    const img = await wc.capturePage().catch(() => null);
    return img && !img.isEmpty() ? `data:image/jpeg;base64,${img.toJPEG(85).toString("base64")}` : "";
  }

  focus(plugin: unknown): void {
    this.keys.give(plugin === true);
  }

  /** The window is gone, or the app is about to end. */
  removeAll(): void {
    this.remove();
  }

  /** Tells the backend how a view ended (it tells the interface). */
  private async end(o: Opened, http: string, how: End): Promise<void> {
    await fetch(`${http}/sk/plugins/${o.view}/end?how=${how}`, { method: "DELETE", headers: { authorization: `Bearer ${o.token}` } }).catch(() => undefined);
  }

  /** `told`: the backend is being told how it ended; the channel, whose end says "closed", waits. */
  private remove(view?: string, told: Promise<void> = Promise.resolve()): void {
    const s = this.shown;
    if (!s || (view !== undefined && s.view !== view)) return;
    this.shown = null;
    clearInterval(s.watch);
    this.window()?.contentView.removeChildView(s.web);
    if (!s.web.webContents.isDestroyed()) s.web.webContents.close({ waitForBeforeUnload: false });
    this.keys.give(false);
    void told.finally(() => s.channel.close());
  }

  private look(): void {
    const s = this.shown;
    if (!s || s.over || s.web.webContents.isDestroyed()) return;
    const now = beside();
    s.before = leastOf(s.before, now);
    if (memoryOf(s.web.webContents.getOSProcessId()) + grownBy(s.before, now) > MEMORY_KB) this.stop(s, "memory");
  }
}

/** The program's own page, while it tries the walls. */
const checkAnswer = (url: string, s: Tried | undefined): Response | null => (url.startsWith(CHECK_URL) && s?.checked ? new Response(checkPage, { headers: { "content-type": "text/html; charset=utf-8" } }) : null);

/** What other processes hold for a page, KB: the main one its blobs, the one that draws (its id as well, it
 *  may be started anew) its canvases and WebGL's textures. The window's own page has some in there too. */
export interface Beside {
  main: number;
  gpu: { pid: number; kb: number };
}
const beside = (): Beside => {
  const pid = app.getAppMetrics().find((p) => p.type === "GPU")?.pid ?? 0;
  return { main: memoryOf(process.pid), gpu: { pid, kb: memoryOf(pid) } };
};
/** The least it was: what a view before this one had left goes only now and then. */
export const leastOf = (was: Beside, now: Beside): Beside => ({
  main: Math.min(was.main, now.main),
  // (another process than then: all of it is since)
  gpu: { pid: now.gpu.pid, kb: was.gpu.pid === now.gpu.pid ? Math.min(was.gpu.kb, now.gpu.kb) : 0 },
});
export const grownBy = (was: Beside, now: Beside): number => now.main - was.main + (now.gpu.kb - was.gpu.kb);

/** What a process of the app takes, KB; 0 when there is no such one. */
function memoryOf(pid: number): number {
  const m = app.getAppMetrics().find((p) => p.pid === pid)?.memory;
  return m ? (m.privateBytes ?? m.workingSetSize) : 0;
}

/** `work`, or an error when it takes longer than `ms`. */
async function within(ms: number, work: () => Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_ok, no) => (timer = setTimeout(() => no(new Error("the plugin's page could not be closed off")), ms)));
  try {
    await Promise.race([work(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The preload of a plugin's page, next to this file's folder in the build. */
export const pluginPreload = (here: string): string => join(here, "../preload/plugin.cjs");

/** Ending the app may hang in Chromium or a driver after a view's process was ended by force: then
 *  this ends the process, from a thread of its own. */
export function endForSure(ms: number): void {
  new Worker(`setTimeout(() => process.kill(${process.pid}, "SIGKILL"), ${ms})`, { eval: true }).unref();
}
