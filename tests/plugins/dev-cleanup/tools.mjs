// 单元测试用的 `sk.tools`：背后是真的 SpaceKnife（`spaceknife-cli mcp`，和插件用的是同一份工具），
// 这样查询的写法、嵌套时列哪一个，测的都是真的引擎，不是照着文档另写的一份。
// 用哪个程序：环境变量 SPACEKNIFE_CLI，没有就找 cargo 编出来的。

import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const ROOT = join(import.meta.dirname, "../../..");
const exe = process.platform === "win32" ? "spaceknife-cli.exe" : "spaceknife-cli";
export const findCli = () => [process.env.SPACEKNIFE_CLI, ...["debug", "release"].map((p) => join(process.env.CARGO_TARGET_DIR ?? join(ROOT, "target"), p, exe))].find((p) => p && existsSync(p));

/** @param env 另外的环境变量，比如 tree.mjs 的 cloudIn() */
export async function startTools(home, env = {}) {
  const cli = findCli();
  if (!cli) throw new Error("没有 spaceknife-cli：先 cargo build -p sk-server --bin spaceknife-cli，或用 SPACEKNIFE_CLI 指出来");
  mkdirSync(home, { recursive: true });
  const child = spawn(cli, ["mcp"], { env: { ...process.env, ...env, SPACEKNIFE_HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let n = 0;
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const request = (method, params) =>
    new Promise((ok, no) => {
      waiting.set(++n, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
      send({ id: n, method, params });
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dev-cleanup-test", version: "0" } });
  send({ method: "notifications/initialized" });
  const calls = [];
  return {
    calls,
    async call(name, args = {}, { signal } = {}) {
      signal?.throwIfAborted();
      calls.push({ name, args });
      const r = await request("tools/call", { name, arguments: args });
      signal?.throwIfAborted();
      if (r.isError) throw new Error(r.content[0].text);
      return r.structuredContent;
    },
    stop: () => new Promise((done) => (child.once("exit", done), child.stdin.end(), setTimeout(() => child.kill(), 3000).unref())),
  };
}
