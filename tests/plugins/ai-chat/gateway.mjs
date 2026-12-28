// 真服务测试用的转发口：插件连它（本机），它加上密钥、只转给 api.anthropic.com，边转边按 usage 算钱，到上限
// 就不再转。密钥只在这个进程的内存里：不打印、不落盘，程序和插件都拿不到。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";

const UPSTREAM = "https://api.anthropic.com";
/** 每百万 token 的价钱（美元，2026-12-28）。Haiku 一次提示超过 10 万 token 时贵 5 倍。 */
const PRICES = [
  [/haiku/, { input: 0.1, output: 0.5, read: 0.01, write: 0.125, long: 5 }],
  [/sonnet/, { input: 2, output: 10, read: 0.1, write: 2.5, long: 1 }],
];
export function priceOf(model) {
  const p = PRICES.find(([re]) => re.test(model))?.[1];
  if (!p) throw new Error(`不知道 ${model} 的价钱，不测`);
  return p;
}
export function costOf(model, u) {
  const p = priceOf(model);
  const [fresh, read, write, output] = [u.input_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, u.output_tokens ?? 0];
  const times = fresh + read + write > 100_000 ? p.long : 1;
  return (times * (fresh * p.input + read * p.read + write * p.write + output * p.output)) / 1e6;
}

/** 从 `.env` 里取一项；别的行不看，出错时也不把内容写出来。 */
export function keyFrom(file, name = "ANTHROPIC_API_KEY") {
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(l));
  const value = line?.slice(line.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  if (!value) throw new Error(`${file} 里没有 ${name}`);
  return value;
}

/** @param o `key`：返回密钥的函数；`budget`：美元；`ledger`：记账的文件，几次运行加在一起算；
 *  `upstream`：只有对着假服务试跑时才给，而且只许本机 */
export async function startGateway({ key, budget, ledger, upstream = UPSTREAM }) {
  if (upstream !== UPSTREAM && !/^http:\/\/127\.0\.0\.1:\d+$/.test(upstream)) throw new Error("只转给 api.anthropic.com，或者本机的假服务");
  const g = { spent: ledger && existsSync(ledger) ? JSON.parse(readFileSync(ledger, "utf8")).spent : 0, held: 0, calls: [], refused: 0, badKey: false, dropped: 0 };
  const start = g.spent;
  g.here = () => g.spent - start;
  const book = (call) => {
    g.spent += call.cost;
    g.calls.push(call);
    if (ledger) writeFileSync(ledger, JSON.stringify({ spent: g.spent, at: new Date().toISOString() }));
  };
  const server = http.createServer(async (q, r) => {
    const bytes = [];
    for await (const d of q) bytes.push(d);
    const body = Buffer.concat(bytes);
    const path = q.url;
    const no = (status, type, message) => r.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type, message } }));
    // 测试自己用的开关
    const control = /^\/test\/(bad-key|good-key|state)$/.exec(path)?.[1];
    if (control) {
      if (control !== "state") g.badKey = control === "bad-key";
      return r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ dropped: g.dropped }));
    }
    if (!/^\/v1\/(messages|models(\?[\w=&]*)?)$/.test(path)) return no(404, "not_found_error", "not forwarded by the test");
    const asks = path === "/v1/messages";
    let model = "";
    let hold = 0;
    if (asks) {
      const b = JSON.parse(body);
      model = b.model;
      const p = priceOf(model);
      // 最坏的情况先占着：提示一个字节都没有缓存，回答写到上限
      hold = ((body.length / 2) * p.write * (body.length / 2 > 100_000 ? p.long : 1) + b.max_tokens * p.output) / 1e6;
      if (g.spent + g.held + hold > budget) {
        g.refused++;
        return no(402, "billing_error", `the test's budget of $${budget} is used up`);
      }
      g.held += hold;
    }
    const stop = new AbortController();
    let done = false;
    r.on("close", () => {
      if (!done) (g.dropped++, stop.abort());
    });
    const usage = {};
    let written = 0;
    let whole = false;
    const began = Date.now();
    let first = null;
    let status = 0;
    // 记一次账：服务说完了就记（连接过很久才关），没说完的在断开时记
    let booked = false;
    const settle = () => {
      if (booked) return;
      booked = true;
      g.held -= hold;
      if (asks) book({ model, status, usage, cost: usage.input_tokens === undefined ? 0 : costOf(model, usage), ms: Date.now() - began, first, stopped: stop.signal.aborted });
    };
    try {
      const headers = { "content-type": "application/json", accept: q.headers.accept ?? "*/*", "anthropic-version": q.headers["anthropic-version"] ?? "", "x-api-key": g.badKey ? "sk-ant-not-a-key" : key(), "user-agent": "spaceknife-plugin-test" };
      const a = await fetch(upstream + path, { method: q.method, headers, body: asks ? body : undefined, signal: stop.signal, redirect: "error" });
      status = a.status;
      const keep = ["content-type", "retry-after"].flatMap((h) => (a.headers.get(h) ? [[h, a.headers.get(h)]] : []));
      r.writeHead(status, Object.fromEntries(keep));
      let rest = "";
      const decode = new TextDecoder();
      for await (const piece of a.body) {
        first ??= Date.now() - began;
        r.write(piece);
        if (!asks) continue;
        rest += decode.decode(piece, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop();
        for (const l of lines) {
          if (!l.startsWith("data:")) continue;
          const v = JSON.parse(l.slice(5));
          Object.assign(usage, v.message?.usage, v.usage);
          if (v.delta?.stop_reason) whole = true; // 最后的用量到了：这以后断开，不用估
          if (v.type === "message_stop") settle();
          written += (v.delta?.text ?? v.delta?.thinking ?? v.delta?.partial_json ?? "").length;
        }
      }
      done = true;
      r.end();
    } catch (e) {
      done = true;
      if (!r.headersSent) no(502, "api_error", `the test could not reach the service: ${e.cause?.code ?? e.name}`);
      else r.destroy();
    } finally {
      // 中途断开的没有最后的用量：输出按写了多少字往多里估
      if (stop.signal.aborted && !whole) {
        usage.output_tokens = Math.max(usage.output_tokens ?? 0, written);
        usage.input_tokens ??= Math.ceil(body.length / 2);
      }
      settle();
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  g.url = `http://127.0.0.1:${server.address().port}`;
  g.close = () => (server.closeAllConnections(), new Promise((ok) => server.close(ok)));
  return g;
}
