// @vitest-environment happy-dom
// An update that closes SpaceKnife stops the backend first, and the window outlives it for a moment:
// that is what the window says then, not that something broke (seen by a user going from 0.3.7 to
// 0.3.8: 「后端连接中断 · 正在重连」, and it had worked). A backend that goes at any other time is
// still said to be gone, while an update is being prepared too.

import { mount } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdateStatus } from "@/protocol/generated";
import type { BackendState, SkApi } from "@/shared/api";

/** The backends that answer now, by address, and every session there was. */
const net = vi.hoisted(() => ({ up: new Set<string>(), sessions: [] as { url: string; open: boolean; end: () => void }[] }));

vi.mock("@/protocol/rpc", async (original) => ({
  ...(await original<object>()),
  Rpc: class {
    url = "";
    open = false;
    closed: (() => void)[] = [];
    connect = async (url: string) => {
      this.url = url;
      if (!net.up.has(url)) {
        await new Promise((r) => setTimeout(r, 2000)); // Windows takes as long to refuse a local port
        throw new Error("refused");
      }
      this.open = true;
      net.sessions.push(this as never);
      return { server: { version: "0" } };
    };
    end = () => {
      if (!this.open) return;
      this.open = false;
      for (const f of this.closed) f();
    };
    close = this.end;
    on = () => undefined;
    onBinary = () => undefined;
    onClose = (f: () => void) => void this.closed.push(f);
    call = async (method: string) => {
      if (method === "settings.get") return { settings: [], values: {}, meta: [] };
      if (method === "volume.list") return { volumes: [] };
      if (method === "snapshot.list") return { snapshots: [] };
      if (method === "scan.list") return { scans: this.url === "ws://a" ? [{ scan_id: "s1", state: "done", roots: [{ path: "D:/a" }], items: 3, elapsed_s: 1, method: "hard", source: "scan", pending_dirs: 0 }] : [] };
      if (method === "plugin.list") return { plugins: [] };
      if (method === "update.status") return status;
      if (method === "view.open") return { state: { view_id: "v2", scan_id: "s1" } };
      return {};
    };
  },
}));

let status: UpdateStatus;
/** What the shell tells the page of its backend. */
let shellSays: (st: BackendState) => void;
/** The answers of the shell to the clicks, in their order: "" when the update is under way. */
let answers: ((reason: string) => void)[];
const install = vi.fn(() => new Promise<string>((ok) => answers.push(ok)));

type App = Awaited<ReturnType<typeof start>>;

/** The page, connected to the backend at ws://a, which has a scan open. `first`: what the shell says of
 * the backend when the page asks first. */
async function start(kind: UpdateStatus["install_kind"] = "nsis", first?: BackendState) {
  vi.resetModules();
  status = { latest: { version: "0.3.9" }, level: "patch", download: { state: "idle", version: null }, install_kind: kind } as unknown as UpdateStatus;
  net.up = new Set(["ws://a"]);
  net.sessions = [];
  answers = [];
  install.mockClear();
  const ready = { state: "ready", info: { url: "ws://a", token: "t", pid: 1 } } as const;
  window.sk = {
    platform: "win32",
    version: "0.3.8",
    backend: async () => first ?? ready,
    onBackend: (f: (st: BackendState) => void) => void (shellSays = f),
    update: { install },
    setTheme: () => undefined,
    setLanguage: () => undefined,
  } as unknown as SkApi;
  const { boot, installUpdate } = await import("./actions");
  const store = await import("./store");
  (await import("@/lib/i18n")).setLang("zh-CN");
  await boot();
  store.set((s) => ({ tabs: [{ ...s.tabs[0]!, id: "x", kind: "scan", scanId: "s1", viewIds: ["v1"] }], active: "x", views: { v1: { state: {} } as never } }));
  const bar = mount((await import("@/components/shell/StatusBar.vue")).default);
  const cover = mount((await import("@/components/shell/UpdateLeaving.vue")).default);
  if (!first) expect(store.get().conn).toBe("ready");
  return { installUpdate, store, bar: () => bar.text(), red: () => bar.find(".danger").exists(), cover: () => cover.text(), warnings: () => store.get().logs.filter((l) => l.level !== "INFO").map((l) => l.message) };
}

/** The backend at `url` ends, and its session with it. */
function ends(url = "ws://a"): void {
  net.up.delete(url);
  for (const s of net.sessions) if (s.url === url) s.end();
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const LOST = "后端连接中断 · 正在重连";

function expectLost(app: App): void {
  expect(app.bar()).toContain(LOST);
  expect(app.red()).toBe(true);
  expect(app.cover()).toBe("");
  expect(app.warnings()).toEqual(["与后端的连接已断开，正在重连…"]);
}

// (each test loads the page's code afresh, which takes its time on a busy computer; the first one most)
vi.setConfig({ testTimeout: 30_000 });
beforeAll(async () => void (await start()), 60_000);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the backend stops for an update", () => {
  it.each([
    ["the shell's word first", 0],
    ["the end of the connection first", 1],
  ])("says that the new version is on its way (%s)", async (_, closeFirst) => {
    const app = await start();
    void app.installUpdate("f.exe", "seamless");
    await wait(0);
    expect(install).toHaveBeenCalledWith("f.exe", "seamless");
    expect(app.cover()).toBe(""); // being prepared: the backend still runs
    if (closeFirst) {
      ends();
      await wait(300);
      expect(app.bar()).not.toContain(LOST);
      shellSays({ state: "updating" });
    } else {
      shellSays({ state: "updating" });
      ends();
    }
    // … and stays so, whatever the attempts to connect say, until the window goes
    for (const ms of [0, 1000, 5000, 20_000]) {
      await wait(ms);
      expect(app.cover()).toContain("正在换上新版本");
      expect(app.cover()).toContain("SpaceKnife 马上会自己重新打开");
      expect(app.bar()).toContain("正在换上新版本");
      expect(app.bar()).not.toContain(LOST);
      expect(app.red()).toBe(false);
    }
    expect(app.warnings()).toEqual([]);
  });

  it("takes the end of the Electron shell's backend for what it is", async () => {
    const app = await start("appimage");
    void app.installUpdate("f.AppImage", "seamless");
    shellSays({ state: "updating" });
    ends();
    shellSays({ state: "exited", code: 0 });
    await wait(3000);
    expect(app.store.get().conn).not.toBe("failed"); // 「后端没有启动」 all over the window
    expect(app.cover()).toContain("正在换上新版本");
  });

  it.each([
    ["nsis", "安装向导会接着打开"],
    ["dmg", "拖进「应用程序」"],
    ["deb", "系统的软件安装程序"],
    ["rpm", "系统的软件安装程序"],
  ] as const)("says what comes next where SpaceKnife does not open again by itself (%s)", async (kind, words) => {
    const app = await start(kind);
    void app.installUpdate("f", "classic");
    shellSays({ state: "updating" });
    ends();
    await wait(1000);
    expect(app.cover()).toContain("SpaceKnife 正在退出");
    expect(app.cover()).toContain(words);
    expect(app.cover()).not.toContain("自己重新打开");
    expect(app.warnings()).toEqual([]);
  });

  it("says after a minute that it did not start in time, not before", async () => {
    const app = await start();
    void app.installUpdate("f.exe", "seamless");
    shellSays({ state: "updating" });
    ends();
    await wait(59_000);
    expect(app.cover()).toContain("正在换上新版本");
    await wait(2000);
    expect(app.cover()).toContain("更新没有按时开始");
    expect(app.cover()).not.toContain("正在换上新版本");
    expect(app.bar()).toContain("更新没有按时开始");
    expect(app.red()).toBe(true);
  });
});

describe("the update does not start", () => {
  const REASON = "无法启动更新：拒绝访问";

  it("goes back to normal with the new backend, and says why", async () => {
    const app = await start();
    void app.installUpdate("f.exe", "seamless");
    shellSays({ state: "updating" });
    ends();
    await wait(2500); // attempts to connect to the old one meanwhile
    expect(app.cover()).toContain("正在换上新版本");
    shellSays({ state: "starting" });
    answers.pop()!(REASON);
    await wait(0);
    expect(app.cover()).toBe("");
    expect(app.store.get().updateInstallError).toBe(REASON);
    net.up.add("ws://b");
    shellSays({ state: "ready", info: { url: "ws://b", token: "t", pid: 2 } });
    await wait(10_000);
    expect(app.store.get().conn).toBe("ready");
    expect(app.store.get().updating).toBeNull();
    expect(app.bar()).not.toContain(LOST);
    expect(app.bar()).not.toContain("正在换上新版本");
    // one session with it, though the page was also trying on its own
    expect(net.sessions.filter((s) => s.url === "ws://b" && s.open)).toHaveLength(1);
    // a minute after the shell's word: nothing of it comes up again
    await wait(60_000);
    expect(app.cover()).toBe("");
  });

  it("goes back to normal in a page that was loaded after the click too", async () => {
    const app = await start("nsis", { state: "updating" });
    await wait(0);
    expect(app.cover()).toContain("正在换上新版本");
    shellSays({ state: "starting" });
    await wait(0);
    expect(app.cover()).toBe("");
    shellSays({ state: "ready", info: { url: "ws://a", token: "t", pid: 1 } });
    await wait(0);
    expect(app.store.get().conn).toBe("ready");
  });

  it("leaves the scans and their pictures alone when the backend never stopped", async () => {
    const app = await start("portable");
    const before = app.store.get();
    void app.installUpdate("f.zip", "seamless");
    await wait(15_000); // unpacked, and asked whether it starts here
    expect(app.store.get().updating).not.toBeNull();
    answers.pop()!(REASON);
    await wait(5000);
    const now = app.store.get();
    expect(now.updating).toBeNull();
    expect(now.updateInstallError).toBe(REASON);
    expect(now.conn).toBe("ready");
    expect(now.scans).toBe(before.scans);
    expect(Object.keys(now.scans)).toEqual(["s1"]);
    expect(now.views).toBe(before.views);
    expect(now.tabs).toBe(before.tabs);
    expect(net.sessions).toHaveLength(1);
    expect(app.warnings()).toEqual([]);
  });

  it("takes a shell that fails to answer for a refusal", async () => {
    const app = await start();
    install.mockImplementationOnce(() => Promise.reject(new Error("no such command")));
    await app.installUpdate("f.exe", "seamless");
    expect(app.store.get().updating).toBeNull();
    expect(app.store.get().updateInstallError).toContain("no such command");
  });

  it("asks the shell once, however often it is clicked", async () => {
    const app = await start("portable");
    void app.installUpdate("f.zip", "seamless");
    void app.installUpdate("f.zip", "seamless");
    expect(install).toHaveBeenCalledTimes(1);
    answers.pop()!(REASON);
    await wait(0);
    void app.installUpdate("f.zip", "seamless");
    expect(install).toHaveBeenCalledTimes(2);
  });
});

describe("a backend that goes by itself is lost as ever", () => {
  it("without an update", async () => {
    const app = await start();
    ends();
    await wait(0);
    expectLost(app);
  });

  it("while an update is being prepared", async () => {
    const app = await start("portable");
    void app.installUpdate("f.zip", "seamless");
    await wait(5000);
    ends();
    await wait(1001); // (the shell's word might still have come)
    expectLost(app);
    await wait(120_000);
    expect(app.bar()).toContain(LOST);
    expect(app.cover()).toBe("");
  });

  it("after an update that did not start", async () => {
    const app = await start("portable");
    void app.installUpdate("f.zip", "seamless");
    answers.pop()!("无法启动更新");
    await wait(0);
    ends();
    await wait(0);
    expectLost(app);
  });

  it("where the file is only shown and SpaceKnife stays", async () => {
    const app = await start("portable");
    void app.installUpdate("f.zip", "classic");
    expect(app.store.get().updating).toBeNull();
    ends();
    await wait(0);
    expectLost(app);
  });

  it("and says that it ended, when the shell does", async () => {
    const app = await start("appimage");
    void app.installUpdate("f.AppImage", "seamless"); // being prepared
    ends();
    shellSays({ state: "exited", code: 3 });
    await wait(5000);
    expect(app.store.get().conn).toBe("failed");
    expect(app.store.get().connMessage).toContain("3");
    expect(app.bar()).toContain("后端不可用");
    expect(app.cover()).toBe("");
  });

  it("and comes back with its scans and one session", async () => {
    const app = await start();
    ends();
    await wait(3000);
    expect(app.bar()).toContain(LOST);
    net.up.add("ws://a");
    await wait(3000);
    expect(app.store.get().conn).toBe("ready");
    expect(app.store.get().scans.s1).toBeDefined();
    expect(net.sessions.filter((s) => s.open)).toHaveLength(1);
  });
});
