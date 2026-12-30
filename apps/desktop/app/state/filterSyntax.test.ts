// @vitest-environment happy-dom
// The two languages of the filter box: every request says which one the text is in, switching keeps
// what was typed in each, and the setting follows the last choice.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SkApi } from "@/shared/api";

const wire = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  answer: new Map<string, (params: Record<string, unknown>) => unknown>(),
}));

vi.mock("@/protocol/rpc", async (original) => {
  const real = await original<typeof import("@/protocol/rpc")>();
  class FakeRpc {
    open = true;
    hello = { server: { version: "0.3.8" }, capabilities: [] };
    async connect() {
      return this.hello;
    }
    on() {}
    onBinary() {}
    onClose() {}
    async call(method: string, params: Record<string, unknown>) {
      wire.calls.push({ method, params });
      const answer = wire.answer.get(method);
      if (!answer) throw new real.RpcError(-32601, `no ${method} here`);
      return answer(params);
    }
    cancellable(method: string, params: Record<string, unknown>) {
      return { promise: this.call(method, params), cancel: () => {} };
    }
  }
  return { ...real, Rpc: FakeRpc };
});

import { boot, clearFilter, defaultFilterSyntax, editFilter, filterByClass, openView, switchFilterSyntax } from "./actions";
import { get, resetState } from "./store";

let port = 2000;
let views = 0;
const box = (id: string) => {
  const v = get().views[id]!;
  return [v.filterSyntax, v.filterText, v.otherFilterText];
};
const last = (method: string) => wire.calls.filter((c) => c.method === method).at(-1)?.params;

describe("the languages of the filter box", () => {
  let values: Record<string, unknown> = {};
  beforeEach(async () => {
    resetState();
    wire.calls.length = 0;
    wire.answer.clear();
    values = {};
    const state = () => ({ values: { ...values }, language: "zh-CN", unit_base: 1024, version: 1 });
    const sk = {
      platform: "win32",
      version: "0.3.8",
      host: "app",
      remote: null,
      justUpdated: false,
      backend: async () => ({ state: "ready", info: { url: `ws://127.0.0.1:${++port}/`, token: "t" } }),
      onBackend: () => () => {},
      setTheme: () => {},
      setLanguage: () => {},
    } as unknown as SkApi;
    vi.stubGlobal("window", Object.assign(window, { sk }));
    wire.answer.set("filter.vocab", () => ({ classes: [] }));
    wire.answer.set("volume.list", () => ({ volumes: [] }));
    wire.answer.set("snapshot.list", () => ({ snapshots: [] }));
    wire.answer.set("scan.list", () => ({ scans: [] }));
    wire.answer.set("settings.get", state);
    wire.answer.set("settings.update", (p) => {
      Object.assign(values, p.values);
      return state();
    });
    wire.answer.set("$/subscribe", () => ({ sub: "x" }));
    wire.answer.set("view.open", () => ({ state: { view_id: `v${++views}` } }));
    wire.answer.set("filter.parse", (p) => ({ text: p.text, syntax: p.syntax, tokens: [], diagnostics: [] }));
    wire.answer.set("view.filter", (p) => ({ state: { view_id: p.view_id }, filter: { text: p.text, syntax: p.syntax } }));
    await boot();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts as the setting says and asks in the view's language", async () => {
    const a = await openView("s1");
    expect(box(a)).toEqual(["skf", "", undefined]);
    await editFilter(a, "*.mp4", 5, true);
    expect(last("filter.parse")).toMatchObject({ text: "*.mp4", syntax: "skf" });
    expect(last("view.filter")).toMatchObject({ view_id: a, syntax: "skf" });
    await switchFilterSyntax(a, "everything");
    expect(values["general.filter_syntax"]).toBe("everything");
    expect(last("view.filter")).toMatchObject({ text: "*.mp4", syntax: "everything" });
    await vi.waitFor(() => expect(defaultFilterSyntax(get())).toBe("everything"));
    expect(box(await openView("s1"))).toEqual(["everything", "", undefined]);
  });

  it("carries the text along, and brings back what was typed in the other language", async () => {
    const a = await openView("s1");
    await editFilter(a, "report", 6, true);
    await switchFilterSyntax(a, "everything"); // nothing typed there yet: the text goes along
    expect(box(a)).toEqual(["everything", "report", "report"]);
    await editFilter(a, "report ext:pdf", 14, true);
    await switchFilterSyntax(a, "skf");
    expect(box(a)).toEqual(["skf", "report", "report ext:pdf"]);
    await switchFilterSyntax(a, "everything");
    expect(box(a)).toEqual(["everything", "report ext:pdf", "report"]);
    // cleared: no filter to come back to in either
    clearFilter(a);
    await switchFilterSyntax(a, "skf");
    expect(box(a)).toEqual(["skf", "", undefined]);
  });

  it("leaves other views' filters as they were written", async () => {
    const a = await openView("s1");
    const b = await openView("s1");
    await editFilter(b, "*.iso;>1gb", 10, true);
    await switchFilterSyntax(a, "everything");
    expect(box(a)).toEqual(["everything", "", undefined]);
    expect(box(b)).toEqual(["skf", "*.iso;>1gb", undefined]);
  });

  it("filters by a class in the view's language", async () => {
    const a = await openView("s1");
    filterByClass(a, "程序/系统");
    expect(box(a)[1]).toBe(":class:程序/系统");
    await switchFilterSyntax(a, "everything");
    filterByClass(a, "System files");
    expect(box(a).slice(0, 2)).toEqual(["everything", 'class:"System files"']);
  });
});
