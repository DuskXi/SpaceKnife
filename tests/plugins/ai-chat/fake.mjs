// 假的模型服务：按脚本回答，流的格式和真的一样（OpenAI 兼容、Ollama 原生）。单元测试和真程序里的
// 验收（run.mjs）都用它；不连外网。
//
// answer({ service, body, last, tools, turn }) 决定怎么答，返回：
//   { thinking, text, calls: [{ name, args }], usage, length, pause, endless, cut,
//     error: { status, body, headers } }
//   pause：两段之间等多少毫秒；endless：一直说下去；cut：说到一半断开

import http from "node:http";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 切成小段，也切在字的中间（代理对除外，那是 JSON 的事）。 */
const pieces = (text, n = 7) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, "gu")) ?? [];

export async function startFake(answer, { models = [{ name: "fake:tools", size: 5e9, capabilities: ["completion", "tools", "thinking"] }, { name: "fake:plain", size: 2e9, capabilities: ["completion"] }], context = 32768 } = {}) {
  const fake = { requests: [], dropped: 0, loaded: [], port: 0, answer, pulls: 0 };
  const server = http.createServer(async (q, r) => {
    let text = "";
    for await (const d of q) text += d;
    const path = new URL(q.url, "http://x").pathname;
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {}
    const entry = { method: q.method, path, headers: q.headers, body };
    fake.requests.push(entry);
    let finished = false;
    let gone = false;
    r.on("close", () => {
      gone = true;
      if (!finished) fake.dropped++;
    });
    const json = (status, v, headers = {}) => ((finished = true), r.writeHead(status, { "content-type": "application/json", ...headers }), r.end(JSON.stringify(v)));
    const wait = async (ms) => {
      if (ms) await sleep(ms);
      return !gone;
    };

    if (path === "/v1/models") return json(200, { object: "list", data: models.map((m) => ({ id: m.name, object: "model", created: 1, owned_by: "fake", context_length: context })) });
    if (path === "/api/version") return json(200, { version: "0.99.0" });
    if (path === "/api/tags") return json(200, { models: models.map((m) => ({ name: m.name, model: m.name, modified_at: "2026-12-01T00:00:00Z", size: m.size, digest: "x", details: { parameter_size: "8B", quantization_level: "Q4_K_M" }, capabilities: m.capabilities })) });
    if (path === "/api/show") {
      const m = models.find((x) => x.name === body.model);
      if (!m) return json(404, { error: `model '${body.model}' not found` });
      return json(200, { capabilities: m.capabilities, details: {}, thinking: m.capabilities.includes("thinking") ? { values: [false, true], default: true } : undefined, model_info: { "general.architecture": "fake", "fake.context_length": context, "fake.block_count": 32, "fake.embedding_length": 4096, "fake.attention.head_count": 32, "fake.attention.head_count_kv": 8 } });
    }
    if (path === "/api/ps") return json(200, { models: fake.loaded });
    if (path === "/api/pull") {
      fake.pulls++;
      r.writeHead(200, { "content-type": "application/x-ndjson" });
      r.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
      if (body.model === "nothing") {
        finished = true;
        return r.end(`${JSON.stringify({ error: "pull model manifest: file does not exist" })}\n`);
      }
      for (let i = 1; i <= 20 && (await wait(60)); i++) r.write(`${JSON.stringify({ status: "pulling abc", digest: "sha256:abc", total: 5e9, completed: i * 2.5e8 })}\n`);
      if (gone) return;
      finished = true;
      return r.end(`${JSON.stringify({ status: "success" })}\n`);
    }

    const service = path === "/v1/chat/completions" ? "openai" : path === "/api/chat" ? "ollama" : null;
    if (!service) return json(404, "nothing here");
    if (service === "ollama" && !body.messages.length) {
      fake.loaded = fake.loaded.filter((m) => m.model !== body.model);
      return json(200, { model: body.model, message: { role: "assistant", content: "" }, done: true, done_reason: "unload" });
    }
    if (service === "ollama") {
      const m = models.find((x) => x.name === body.model);
      if (!m) return json(404, { error: `model "${body.model}" not found, try pulling it first` });
      if (body.tools?.length && !m.capabilities.includes("tools")) return json(400, { error: `registry.ollama.ai/library/${body.model} does not support tools` });
      fake.loaded = [{ name: body.model, model: body.model, size: 6e9, size_vram: 6e9, context_length: body.options?.num_ctx ?? 4096, expires_at: new Date(Date.now() + 3e5).toISOString() }];
    }
    const turn = body.messages.slice(body.messages.findLastIndex((m) => m.role === "user") + 1).filter((m) => m.role === "assistant").length;
    const a = await fake.answer({ service, body, entry, last: body.messages.at(-1), tools: (body.tools ?? []).map((t) => t.function.name), turn });
    if (a.error) return json(a.error.status, a.error.body, a.error.headers);
    const usage = a.usage ?? { input: 1200 + body.messages.length * 50, output: 40 };

    if (service === "openai") {
      r.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta, finish = null) => r.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      send({ role: "assistant", content: "" });
      r.write(": keep-alive\n\n");
      for (const p of pieces(a.thinking ?? "")) if (await wait(a.pause)) send({ reasoning_content: p });
      for (const p of pieces(a.text ?? "")) if (await wait(a.pause)) send({ content: p });
      while (a.endless && (await wait(a.pause || 20))) send({ content: "再说一句。" });
      if (gone) return;
      if (a.cut) return (await sleep(50), r.destroy());
      (a.calls ?? []).forEach((c, index) => {
        const args = pieces(JSON.stringify(c.args), 5);
        send({ tool_calls: [{ index, id: `call_${fake.requests.length}_${index}`, type: "function", function: { name: c.name, arguments: "" }, ...(c.extra && { extra_content: c.extra }) }] });
        for (const p of args) send({ tool_calls: [{ index, function: { arguments: p } }] });
      });
      send({}, a.length ? "length" : a.calls?.length ? "tool_calls" : "stop");
      if (body.stream_options?.include_usage) r.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: usage.input, completion_tokens: usage.output } })}\n\n`);
      finished = true;
      return r.end("data: [DONE]\n\n");
    }

    r.writeHead(200, { "content-type": "application/x-ndjson" });
    const send = (message, more = { done: false }) => r.write(`${JSON.stringify({ model: body.model, created_at: "2026-12-28T00:00:00Z", message: { role: "assistant", content: "", ...message }, ...more })}\n`);
    for (const p of pieces(a.thinking ?? "")) if (await wait(a.pause)) send({ thinking: p });
    for (const p of pieces(a.text ?? "")) if (await wait(a.pause)) send({ content: p });
    while (a.endless && (await wait(a.pause || 20))) send({ content: "再说一句。" });
    if (gone) return;
    if (a.cut) return (await sleep(50), r.destroy());
    for (const c of a.calls ?? []) send({ tool_calls: [{ id: `call_${Math.random().toString(36).slice(2, 10)}`, function: { index: 0, name: c.name, arguments: c.args } }] });
    send({}, { done: true, done_reason: a.length ? "length" : "stop", total_duration: 3e9, load_duration: 1e8, prompt_eval_count: usage.input, prompt_eval_duration: 5e8, eval_count: usage.output, eval_duration: 2e9 });
    finished = true;
    r.end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  fake.port = server.address().port;
  fake.close = () => (server.closeAllConnections(), new Promise((ok) => server.close(ok)));
  fake.chats = () => fake.requests.filter((x) => x.path.endsWith("/chat/completions") || (x.path === "/api/chat" && x.body.messages.length));
  return fake;
}
