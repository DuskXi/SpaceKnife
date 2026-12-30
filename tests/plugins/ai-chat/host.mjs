// 单元测试用的 `sk`：接口和错误码照 docs/plugins.md 第 5 节，联网真的发到本机的假服务。

import { readFileSync } from "node:fs";
export class SkError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// 真的程序的工具各有哪些参数（从 sk.tools.list() 导出的，没有说明文字）
const SCHEMAS = JSON.parse(readFileSync(new URL("schemas.json", import.meta.url), "utf8"));

/** @param at 每个地址 id 在哪：`{ ollama: "http://127.0.0.1:1234/", openai: "…/v1/" }` */
export function makeHost({ at = {}, tools = {}, quota = Infinity } = {}) {
  const store = new Map();
  const host = { at, tools, store, denied: new Set(), failed: [], calls: [], quota, sets: [], keys: new Set(["claude-key", "gemini-key"]), places: {} }; // places：装作地址在哪（算钱要看主机名） // keys：填过的密钥
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  // 程序的存储读回来时键按字母排（serde_json），不是存进去的顺序
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const may = (p) => {
    if (host.denied.has(p)) throw new SkError("PERMISSION_DENIED", `the user has not allowed ${p}`);
  };
  host.sk = {
    net: {
      async fetch({ endpoint, path = "", method, headers = {}, body, signal }) {
        may("net");
        if (!host.at[endpoint]) throw new SkError("NOT_CONFIGURED", "the user has not entered this address yet");
        let r;
        try {
          r = await fetch(new URL(path, host.at[endpoint]), { method: method ?? (body === undefined ? "GET" : "POST"), headers, body, signal, redirect: "manual" });
        } catch (e) {
          if (signal?.aborted) throw signal.reason;
          host.failed.push(`${endpoint}/${path} ${e.cause?.code ?? e.cause?.message ?? e.message}`);
          throw new SkError("NET_FAILED", `no connection: ${e.message}`);
        }
        const read = async function* () {
          const d = new TextDecoder();
          try {
            for await (const b of r.body ?? []) yield d.decode(b, { stream: true });
          } catch (e) {
            if (signal?.aborted) throw signal.reason;
            host.failed.push(`${endpoint}/${path} 读到一半 ${e.cause?.code ?? e.message}`);
            throw new SkError("NET_FAILED", `the connection: ${e.message}`);
          }
        };
        const text = async () => {
          let all = "";
          for await (const t of read()) all += t;
          return all;
        };
        return { status: r.status, ok: r.ok, headers: r.headers, body: { [Symbol.asyncIterator]: read }, text, json: async () => JSON.parse(await text()) };
      },
    },
    secrets: { has: async (id) => host.keys.has(id) },
    endpoints: { get: async (id) => (host.at[id] && host.places[id]) || (host.at[id] ? { host: new URL(host.at[id]).host, reach: "loopback" } : null) },
    context: async () => ({ language: "zh-CN", theme: "light", scan: { scan_id: "s1" } }),
    tools: {
      list: async () => Object.entries(host.tools).map(([name, t]) => ({ name, title: name, description: t.description ?? name, input_schema: t.input_schema ?? SCHEMAS[name] ?? { type: "object", properties: {} }, read_only: true })),
      async call(name, args, { signal } = {}) {
        signal?.throwIfAborted();
        host.calls.push({ name, args: copy(args) });
        const out = await host.tools[name].run(args, signal);
        if (out instanceof Error) throw out;
        return copy(out);
      },
    },
    store: {
      get: async (k) => sorted(copy(store.get(k))),
      async set(k, v) {
        if (JSON.stringify([...store.entries()].filter(([x]) => x !== k)).length + JSON.stringify(v).length > host.quota) throw new SkError("QUOTA", "the store is full");
        host.sets.push(k);
        store.set(k, copy(v));
      },
      delete: async (k) => void store.delete(k),
      keys: async () => [...store.keys()],
    },
  };
  globalThis.sk = host.sk;
  return host;
}
