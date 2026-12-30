// spaceknife-cli: finding it, asking it, and talking to it while the preview is open.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** Where it is: SPACEKNIFE_CLI, then the one that made this plugin (.sk/cli.json), then the PATH. */
export function findCli(root = process.cwd()) {
  if (process.env.SPACEKNIFE_CLI) return process.env.SPACEKNIFE_CLI;
  try {
    const { cli } = JSON.parse(readFileSync(join(root, ".sk", "cli.json"), "utf8"));
    if (existsSync(cli)) return cli;
  } catch {
    // there is none: a fresh clone, or another computer
  }
  return "spaceknife-cli";
}

const HOW = "Set SPACEKNIFE_CLI to where spaceknife-cli is (it comes with SpaceKnife 0.3.8 or later).";

/** Runs it to its end; what it says goes to the terminal. */
export function runCli(args, { root, env = {}, quiet = false } = {}) {
  const cli = findCli(root);
  const { status, error, stderr } = spawnSync(cli, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", quiet ? "ignore" : "inherit", quiet ? "pipe" : "inherit"], windowsHide: true, encoding: "utf8" });
  if (error) throw new Error(`Can't run ${cli}: ${error.message}. ${HOW}`);
  if (status && quiet) throw new Error(`${cli} ${args.join(" ")}: ${stderr.trim() || `ended with ${status}`}`);
  return status ?? 1;
}

/** SpaceKnife's own tools, as `spaceknife-cli mcp` has them: started when the first is called, and again
 *  when it has ended. `home` is a data folder of its own; without, it is the user's. */
export function openTools({ root, home }) {
  let now = null;
  const start = () => {
    const cli = findCli(root);
    const env = { ...process.env };
    if (home) env.SPACEKNIFE_HOME = home;
    const child = spawn(cli, ["mcp"], { cwd: root, env, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    const waiting = new Map();
    let ids = 0;
    const over = (why) => {
      if (now?.child === child) now = null;
      for (const w of waiting.values()) w.no(new Error(why));
      waiting.clear();
    };
    child.on("error", (e) => over(`Can't run ${cli}: ${e.message}. ${HOW}`));
    child.on("exit", (code) => over(`${cli} has ended (${code})`));
    child.stdin.on("error", () => {}); // (it has ended: that is told above)
    createInterface({ input: child.stdout }).on("line", (line) => {
      const m = JSON.parse(line);
      waiting.get(m.id)?.ok(m);
      waiting.delete(m.id);
    });
    const post = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    const ask = (method, params, signal) =>
      new Promise((ok, no) => {
        const id = ++ids;
        waiting.set(id, { ok, no });
        signal?.addEventListener("abort", () => waiting.delete(id) && (post({ method: "notifications/cancelled", params: { requestId: id } }), no(new Error("cancelled"))), { once: true });
        post({ id, method, params });
      });
    const ready = ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "plugin-preview", version: "1" } }).then((m) => {
      if (m.error) throw new Error(m.error.message);
      post({ method: "notifications/initialized" });
    });
    return { child, ask, ready };
  };
  return {
    async call(name, args, signal) {
      now ??= start();
      const { ask, ready } = now;
      await ready;
      const { result, error } = await ask("tools/call", { name, arguments: args }, signal);
      const text = result?.content?.map((c) => c.text ?? "").join("") ?? error?.message;
      if (error || result.isError) throw new Error(text);
      return JSON.parse(text);
    },
    stop() {
      now?.child.kill();
      now = null;
    },
  };
}
