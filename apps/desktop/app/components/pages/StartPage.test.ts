// @vitest-environment happy-dom
// The start page checks a typed path once, shortly after typing stops: the check's answer, kept
// with the form, must not start the same check again (it did, about three times a second, for as
// long as the path stayed there).

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { SkApi } from "@/shared/api";
import type { VolumeInfo } from "@/protocol/generated";
import { activeTab, patchStartForm, resetState, set } from "@/state/store";

const call = vi.fn(async (method: string, _params?: unknown) => (method === "scan.check_paths" ? { items: [] } : {}));
vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  call: (method: string, params?: unknown) => call(method, params),
}));

const { default: StartPage } = await import("./StartPage.vue");

const checks = () => call.mock.calls.filter(([m]) => m === "scan.check_paths");

beforeEach(() => {
  resetState();
  call.mockClear();
  vi.useFakeTimers();
  window.sk = {
    platform: "win32",
    host: "app",
    version: "0.0.0",
    versions: { runtime: "Tauri", runtimeVersion: "2", webview: "1" },
    shell: { openPath: vi.fn(), openExternal: vi.fn(), copyText: vi.fn() },
    dialog: { openFolders: vi.fn(async () => []), openSnapshot: vi.fn(async () => null) },
    files: { pathOf: () => "", onDropPaths: () => () => {}, onDragState: () => () => {} },
  } as unknown as SkApi;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("StartPage", () => {
  it("lists this computer's drives first, then the others with where they are", () => {
    const vol = (mount: string, place: VolumeInfo["place"], service = "", remote = ""): VolumeInfo =>
      ({ mount_point: mount, label: "", fs_type: "NTFS", media: "ssd", total: 100, used: 50, free: 50, reason: "", note: "", is_remote: place === "lan", place, service, remote_path: remote }) as VolumeInfo;
    set({ volumes: [vol("G:\\", "cloud", "Google Drive"), vol("C:\\", "local"), vol("Z:\\", "lan", "SMB", "\\\\nas\\media"), vol("D:\\", "local")] });
    const w = mount(StartPage, { props: { tab: activeTab() } });
    expect(w.findAll(".volume").map((b) => b.attributes("data-mp"))).toEqual(["C:\\", "D:\\", "Z:\\", "G:\\"]);
    // the group's name comes right before the first of them
    const group = w.find(".volumes-group");
    expect(group.text()).toBe("不在这台电脑上");
    expect(group.element.nextElementSibling?.getAttribute("data-mp")).toBe("Z:\\");
    expect(w.findAll(".volume.away .place").map((p) => p.text())).toEqual(["局域网 · \\\\nas\\media", "云盘 · Google Drive"]);
    expect(w.findAll(".volume:not(.away) .place")).toHaveLength(0);
    w.unmount();
    set({ volumes: [vol("C:\\", "local")] });
    const own = mount(StartPage, { props: { tab: activeTab() } });
    expect(own.find(".volumes-group").exists()).toBe(false);
    own.unmount();
  });

  it("checks a typed path once, and not again when the answer comes", async () => {
    const tab = activeTab();
    const w = mount(StartPage, { props: { tab } });
    patchStartForm(tab.id, { path: "D:\\Games" });
    await nextTick();
    expect(checks()).toHaveLength(0); // not while typing
    await vi.advanceTimersByTimeAsync(300);
    expect(checks()).toEqual([["scan.check_paths", { paths: ["D:\\Games"] }]]);
    // the answer is kept with the form; seconds later, still the one check
    await vi.advanceTimersByTimeAsync(5000);
    expect(checks()).toHaveLength(1);
    // another path: checked once more
    patchStartForm(tab.id, { path: "D:\\Work" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(checks().map(([, p]) => p)).toEqual([{ paths: ["D:\\Games"] }, { paths: ["D:\\Work"] }]);
    w.unmount();
  });
});
