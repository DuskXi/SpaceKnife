// @vitest-environment happy-dom
// 「AI 助手连接」 (settings › advanced): what the app's MCP server is doing, and the configuration an
// assistant takes, copied with the token; for the server and for `spaceknife-cli mcp`.

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { McpStatus } from "@/protocol/generated";

const calls = vi.hoisted(() => ({ status: null as unknown, token: "tok-0123456789abcdef" }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (method: string, params: { regenerate?: boolean }) => {
    if (method === "mcp.status") return calls.status;
    if (method === "mcp.token") {
      if (params.regenerate) calls.token = "new-0123456789abcdef";
      return { token: calls.token };
    }
    throw new Error(method);
  }),
}));

import McpConnect from "./McpConnect.vue";

const status = (s: Partial<McpStatus>): McpStatus => ({
  enabled: false,
  running: false,
  url: "http://127.0.0.1:47330/mcp",
  port: 47330,
  error: "",
  cli: "C:\\Program Files\\SpaceKnife\\spaceknife-cli.exe",
  ...s,
});

function mountWith(s: McpStatus) {
  calls.status = s;
  const copyText = vi.fn();
  vi.stubGlobal("window", Object.assign(window, { sk: { shell: { copyText } } }));
  return { w: mount(McpConnect), copyText };
}

afterEach(() => vi.unstubAllGlobals());

describe("McpConnect", () => {
  it("copies the server's configuration with the token while it listens", async () => {
    const { w, copyText } = mountWith(status({ enabled: true, running: true }));
    await flushPromises();
    expect(w.text()).toContain("http://127.0.0.1:47330/mcp");
    const [server, token] = w.findAll("button");
    await server!.trigger("click");
    await flushPromises();
    const cfg = JSON.parse(copyText.mock.calls[0]![0] as string);
    expect(cfg.mcpServers.spaceknife).toEqual({
      type: "http",
      url: "http://127.0.0.1:47330/mcp",
      headers: { Authorization: "Bearer tok-0123456789abcdef" },
    });
    await token!.trigger("click");
    await flushPromises();
    expect(copyText).toHaveBeenLastCalledWith("tok-0123456789abcdef");
  });

  it("says how to turn it on while it is off, and copies only the CLI's configuration", async () => {
    const { w, copyText } = mountWith(status({}));
    await flushPromises();
    expect(w.text()).toContain("MCP 服务器");
    const buttons = w.findAll("button");
    expect(buttons[0]!.attributes("disabled")).toBeDefined();
    const cli = buttons[buttons.length - 1]!;
    await cli.trigger("click");
    const cfg = JSON.parse(copyText.mock.calls[0]![0] as string);
    expect(cfg.mcpServers.spaceknife).toEqual({ command: "C:\\Program Files\\SpaceKnife\\spaceknife-cli.exe", args: ["mcp"] });
  });

  it("shows why it does not listen", async () => {
    const { w } = mountWith(status({ enabled: true, error: "无法在 127.0.0.1:47330 上监听：端口已被占用" }));
    await flushPromises();
    expect(w.text()).toContain("端口已被占用");
  });
});
