// @vitest-environment happy-dom
// "Done" over a scan, with what plugins offer to do with it (docs/plugins.md, section 5.3): a scan of a
// few files is over before its tab is there, and is told all the same.

import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { SkApi } from "@/shared/api";

type Status = { scan_id: string; state: string; roots: { path: string }[] };
const back = vi.hoisted(() => ({ on: new Map<string, (e: unknown) => void>(), opened: [] as (() => void)[] }));
const status = (state: string, id = "s1"): Status => ({ scan_id: id, state, roots: [{ path: "D:/a" }] });
vi.mock("@/protocol/rpc", async (original) => ({
  ...(await original<object>()),
  Rpc: class {
    open = true;
    connect = async () => ({ server: { version: "0" } });
    on = (event: string, f: (e: unknown) => void) => void back.on.set(event, f);
    onBinary = () => undefined;
    onClose = () => undefined;
    call = async (method: string, p: { scan_id?: string }) => {
      if (method === "scan.start") return status("scanning");
      if (method === "scan.status") return status("scanning", p.scan_id);
      if (method === "settings.get") return { settings: [], values: {} };
      if (method === "volume.list") return { volumes: [] };
      if (method === "snapshot.list") return { snapshots: [] };
      if (method === "scan.list") return { scans: [] };
      if (method === "plugin.list") return { plugins: [] };
      if (method === "view.open") {
        await new Promise<void>((ok) => back.opened.push(ok)); // the picture takes a moment
        return { state: { view_id: `v-${p.scan_id}`, scan_id: p.scan_id } };
      }
      return {};
    };
  },
}));

import { boot, openPluginScan, startScan } from "./actions";
import { get, resetState, set } from "./store";

const done = (id = "s1") => back.on.get("scan.progress")!({ status: status("done", id) });
const opened = async () => {
  await vi.waitFor(() => expect(back.opened).toHaveLength(1));
  return back.opened.pop()!;
};

beforeAll(async () => {
  const info = { url: "ws://x", token: "t" };
  window.sk = { platform: "win32", version: "0", window: { flash: () => undefined }, backend: async () => ({ state: "ready", info }), onBackend: () => undefined, setTheme: () => undefined, setLanguage: () => undefined } as unknown as SkApi;
  await boot();
  expect(back.on.has("scan.progress")).toBe(true);
});
beforeEach(() => {
  resetState();
  back.opened.length = 0;
});

it("is told when the tab is there", async () => {
  const started = startScan({ roots: ["D:/a"] } as never);
  (await opened())();
  await started;
  expect(get().scanDone).toBeNull();
  done();
  expect(get().scanDone).toBe("s1");
});

it("is told when it was over before that", async () => {
  const started = startScan({ roots: ["D:/a"] } as never);
  const open = await opened();
  done();
  expect(get().tabs.some((x) => x.scanId === "s1")).toBe(false);
  open();
  await started;
  expect(get().tabs.some((x) => x.scanId === "s1")).toBe(true);
  expect(get().scanDone).toBe("s1");
  // once: a second look at the same scan is no news
  set({ scanDone: null });
  const again = startScan({ roots: ["D:/a"] } as never);
  (await opened())();
  await again;
  expect(get().scanDone).toBeNull();
});

it("of one that a plugin started is a word, not that line", async () => {
  set((s) => ({ tabs: [{ ...s.tabs[0]!, id: "x", kind: "scan", scanId: "other" }], active: "x" }));
  const shown = openPluginScan("s2", "助手", false);
  const open = await opened();
  done("s2");
  expect(get().toast).toBeNull();
  open();
  await shown;
  expect(get().scanDone).toBeNull();
  expect(get().toast).toContain("插件「助手」扫完了");
});
