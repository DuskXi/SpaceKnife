// 假的模型服务：按脚本回答，流的格式照各家的文档（OpenAI 兼容、Ollama 原生、Claude 原生、Gemini 的
// 兼容接口）。单元测试和真程序里的验收（run.mjs）都用它；不连外网。
// 该挑剔的地方也挑剔：Claude 的思考块前面的内容变了、工具结果没有紧跟着、带了温度，答 400；Gemini 的
// 工具调用没带回签名，答 400。
//
// answer({ service, body, last, tools, turn }) 决定怎么答，返回：
//   { thinking, text, calls: [{ name, args }], usage, length, pause, endless, cut,
//     error: { status, body, headers } }
//   pause：两段之间等多少毫秒；endless：一直说下去；cut：说到一半断开

import { createHash } from "node:crypto";
import http from "node:http";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 切成小段，也切在字的中间（代理对除外，那是 JSON 的事）。 */
const pieces = (text, n = 7) => text.match(new RegExp(`[\\s\\S]{1,${n}}`, "gu")) ?? [];

const hash = (v) => createHash("sha256").update(JSON.stringify(v)).digest("base64").slice(0, 24);

/** Claude 不收的请求：为什么，收就是 null。思考块的签名就是它前面全部内容的摘要。 */
function claudeRefuses(body, headers) {
  if (headers["anthropic-version"] !== "2026-10-21") return "anthropic-version: header is required";
  if (!body.max_tokens) return "max_tokens: Field required";
  if ("temperature" in body) return "temperature: not supported";
  const plain = (messages) => messages.map((m) => ({ ...m, content: m.content.filter((c) => !c.type.includes("thinking")).map(({ cache_control, ...c }) => c) }));
  const ids = new Set();
  for (const [i, m] of body.messages.entries()) {
    if (m.role === (i ? body.messages[i - 1].role : "assistant")) return "messages: roles must alternate";
    if (m.content.some((c) => c.type === "text" && !c.text.trim())) return "messages: text content blocks must be non-empty";
    const uses = m.content.filter((c) => c.type === "tool_use").map((c) => c.id);
    for (const id of uses) {
      if (!/^[\w-]+$/.test(id) || ids.has(id)) return `messages.${i}: tool_use ids must be unique and match ^[a-zA-Z0-9_-]+$`;
      ids.add(id);
    }
    const results = body.messages[i + 1]?.content.filter((c) => c.type === "tool_result").map((c) => c.tool_use_id) ?? [];
    if (uses.some((id) => !results.includes(id))) return `messages.${i}: tool_use ids were found without tool_result blocks immediately after`;
    for (const c of m.content) {
      if (c.type === "thinking" && c.signature !== signatureOf(body, body.messages.slice(0, i))) return `messages.${i}: this thinking block is bound to a different conversation. Remove the block, or set …`;
    }
  }
  return null;
  function signatureOf(b, before) {
    return hash([b.system.map(({ cache_control, ...x }) => x), b.tools ?? null, plain(before)]);
  }
}
const claudeSignature = (body) => hash([body.system.map(({ cache_control, ...x }) => x), body.tools ?? null, body.messages.map((m) => ({ ...m, content: m.content.filter((c) => !c.type.includes("thinking")).map(({ cache_control, ...c }) => c) }))]);

/** 在一个空着的端口上听。不让系统分（端口 0）：Node 的 fetch 不肯连 6000、6665 到 6669、10080 这些，只报「fetch failed」；
 *  Windows 的动态端口可以设成从 1024 分起，又是挨着分的，轮到那一段时几份测试就一起连不上。 */
export async function listen(server) {
  for (let i = 0; ; i++)
    try {
      return await new Promise((ok, no) => {
        server.once("error", no);
        server.listen(20_000 + Math.floor(Math.random() * 25_000), "127.0.0.1", () => (server.off("error", no), ok()));
      });
    } catch (e) {
      if (i >= 50 || !["EADDRINUSE", "EACCES"].includes(e.code)) throw e; // （有人占着，或者系统留着不让用：换一个）
    }
}

export async function startFake(answer, { models = [{ name: "fake:tools", size: 5e9, capabilities: ["completion", "tools", "thinking"] }, { name: "fake:plain", size: 2e9, capabilities: ["completion"] }], context = 32768, claudes = null } = {}) {
  const fake = { models, refused: [], requests: [], dropped: 0, loaded: [], port: 0, answer, pulls: 0 };
  const server = http.createServer(async (q, r) => {
    // （攒齐了再解码：一个汉字会切在两段之间）
    const bytes = [];
    for await (const d of q) bytes.push(d);
    const text = Buffer.concat(bytes).toString("utf8");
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
    const headersOf = (n) => q.headers[n];
    const wait = async (ms) => {
      if (ms) await sleep(ms);
      return !gone;
    };

    if (path === "/v1/models" && headersOf("anthropic-version")) {
      const yes = { supported: true };
      const no = { supported: false };
      if (claudes) return json(200, { data: claudes.map((id) => ({ type: "model", id, display_name: id, max_input_tokens: 1_000_000, max_tokens: 64_000, capabilities: { effort: { supported: true, low: yes, medium: yes, high: yes }, thinking: { supported: true, types: { adaptive: yes, disabled: no } } } })), has_more: false });
      return json(200, {
        data: [
          { type: "model", id: "claude-test-5", display_name: "Claude Test 5", max_input_tokens: 1_000_000, max_tokens: 128_000, capabilities: { effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: null, max: yes }, thinking: { supported: true, types: { adaptive: yes, disabled: no } } } },
          { type: "model", id: "claude-old-4", display_name: "Claude Old 4", max_input_tokens: 200_000, max_tokens: 8192, capabilities: { effort: { supported: false, low: no }, thinking: { supported: true, types: { adaptive: no, disabled: yes, enabled: yes } } } },
        ],
        has_more: false,
      });
    }
    if (path === "/v1beta/openai/models") return json(200, { object: "list", data: ["gemini-test", "gemini-embedding-1", "imagen-9"].map((id) => ({ id: `models/${id}`, object: "model", owned_by: "google" })) });
    if (path === "/api.json") return fake.prices ? json(200, fake.prices) : json(200, "<html>");
    const library = /^\/v2\/([^/]+)\/([^/]+)\/manifests\/([^/]+)$/.exec(path);
    if (library) return library[2] === "nothing" ? json(404, { errors: [{ code: "MANIFEST_UNKNOWN", message: "manifest unknown" }] }) : json(200, { schemaVersion: 2, config: { size: 487 }, layers: [{ size: 5e9 }, { size: 1723 }] });
    if (path === "/v1/models") return json(200, { object: "list", data: models.map((m) => ({ id: m.name, object: "model", created: 1, owned_by: "fake", context_length: context })) });
    if (path === "/api/version") return json(200, { version: "0.99.0" });
    if (path === "/api/tags") return json(200, { models: models.map((m) => ({ name: m.name, model: m.name, modified_at: "2026-12-01T00:00:00Z", size: m.size, digest: "x", details: { parameter_size: "8B", quantization_level: "Q4_K_M" }, capabilities: m.capabilities })) });
    if (path === "/api/show") {
      const m = models.find((x) => x.name === body.model);
      if (!m) return json(404, { error: `model '${body.model}' not found` });
      return json(200, { capabilities: m.capabilities, details: m.params ? { parameter_size: m.params } : {}, thinking: m.capabilities.includes("thinking") ? { values: [false, true], default: true } : undefined, ...(m.serving && { serving_context_length: m.serving }), model_info: { "general.architecture": "fake", "fake.context_length": m.most ?? context, "fake.block_count": 32, "fake.embedding_length": 4096, "fake.attention.head_count": 32, "fake.attention.head_count_kv": 8 } });
    }
    // （psLate：晚这么多毫秒才答，答的是那时候的）
    if (path === "/api/ps") return void (await new Promise((r) => setTimeout(r, fake.psLate ?? 0).unref()), (fake.psGiven = (fake.psGiven ?? 0) + 1), json(200, { models: fake.loaded }));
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

    const service = { "/v1/chat/completions": "openai", "/v1beta/openai/chat/completions": "gemini", "/api/chat": "ollama", "/v1/messages": "claude" }[path];
    if (!service) return json(404, "nothing here");
    if (service === "ollama" && !body.messages.length) {
      fake.loaded = fake.loaded.filter((m) => m.model !== body.model);
      return json(200, { model: body.model, message: { role: "assistant", content: "" }, done: true, done_reason: "unload" });
    }
    if (service === "ollama") {
      const m = models.find((x) => x.name === body.model);
      if (!m) return json(404, { error: `model "${body.model}" not found, try pulling it first` });
      if (body.tools?.length && !m.capabilities.includes("tools")) return json(400, { error: `registry.ollama.ai/library/${body.model} does not support tools` });
      fake.loaded = [{ name: body.model, model: body.model, size: m.memory ?? 6e9, size_vram: (m.memory ?? 6e9) * (fake.gpu ?? 1), context_length: body.options?.num_ctx ?? 4096, expires_at: new Date(Date.now() + 3e5).toISOString() }];
    }
    if (service === "claude") {
      if (headersOf("x-api-key") === "sk-ant-not-a-key") return json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" }, request_id: "r" });
      const no = claudeRefuses(body, q.headers);
      if (no) fake.refused.push({ why: no, at: fake.requests.length });
      if (no) return json(400, { type: "error", error: { type: "invalid_request_error", message: no }, request_id: "r" });
    }
    const isQuestion = (m) => m.role === "user" && (typeof m.content === "string" || m.content.some((c) => c.type === "text"));
    const since = body.messages.slice(body.messages.findLastIndex(isQuestion) + 1).filter((m) => m.role === "assistant");
    const turn = since.length;
    if (service === "gemini" && since.some((m) => m.tool_calls && !m.tool_calls[0].extra_content?.google?.thought_signature)) return json(400, [{ error: { code: 400, message: "Function call is missing a thought_signature in functionCall parts.", status: "INVALID_ARGUMENT" } }]);
    const a = await fake.answer({ service, body, entry, last: body.messages.at(-1), tools: (body.tools ?? []).map((t) => t.function?.name ?? t.name), turn });
    if (a.error) return json(a.error.status, a.error.body, a.error.headers);
    const usage = a.usage ?? { input: 1200 + body.messages.length * 50, output: 40 };

    if (service === "claude") {
      r.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      const send = (v) => r.write(`event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`);
      let index = -1;
      const block = (content_block) => send({ type: "content_block_start", index: ++index, content_block });
      const delta = (d) => send({ type: "content_block_delta", index, delta: d });
      const end = () => send({ type: "content_block_stop", index });
      send({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 40, cache_creation_input_tokens: 60, cache_read_input_tokens: usage.input - 100, cache_creation: { ephemeral_5m_input_tokens: 60 - (usage.hour ?? 0), ephemeral_1h_input_tokens: usage.hour ?? 0 }, output_tokens: 1 } } });
      send({ type: "ping" });
      if (body.thinking?.type === "adaptive") {
        block({ type: "thinking", thinking: "", signature: "" });
        delta({ type: "thinking_delta", thinking: "" });
        for (const p of pieces(a.thinking ?? "")) if (await wait(a.pause)) delta({ type: "thinking_delta", thinking: p });
        delta({ type: "signature_delta", signature: claudeSignature(body) });
        end();
      }
      if (a.text || a.endless) {
        block({ type: "text", text: "" });
        for (const p of pieces(a.text ?? "")) if (await wait(a.pause)) delta({ type: "text_delta", text: p });
        while (a.endless && (await wait(a.pause || 20))) delta({ type: "text_delta", text: "再说一句。" });
        if (gone) return;
        if (a.cut) return (await sleep(50), r.destroy());
        end();
      }
      if (a.overloaded) {
        finished = true;
        send({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
        return r.end();
      }
      for (const c of a.calls ?? []) {
        block({ type: "tool_use", id: `toolu_${fake.requests.length}_${index}`, name: c.name, input: {} });
        delta({ type: "input_json_delta", partial_json: "" });
        for (const p of pieces(JSON.stringify(c.args), 5)) delta({ type: "input_json_delta", partial_json: p });
        end();
      }
      send({ type: "message_delta", delta: { stop_reason: a.refused ? "refusal" : a.length ? "max_tokens" : a.calls?.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output } });
      finished = true;
      return r.end(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
    }

    if (service !== "ollama") {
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
        send({ tool_calls: [{ index, id: `call_${fake.requests.length}_${index}`, type: "function", function: { name: c.name, arguments: "" }, ...(service === "gemini" && !index && { extra_content: { google: { thought_signature: `SIG${fake.requests.length}` } } }) }] });
        for (const p of args) send({ tool_calls: [{ index, function: { arguments: p } }] });
      });
      send({}, a.length ? "length" : a.calls?.length ? "tool_calls" : "stop");
      if (body.stream_options?.include_usage) r.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: usage.input, completion_tokens: usage.output, ...usage.more } })}\n\n`);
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
  // （空闲 5 秒就断开的话，机器慢时会正好断在插件要接着用的那一刻：ECONNRESET，写着「连不上」）
  server.keepAliveTimeout = 0;
  await listen(server);
  fake.port = server.address().port;
  fake.close = () => (server.closeAllConnections(), new Promise((ok) => server.close(ok)));
  fake.chats = () => fake.requests.filter((x) => x.path.endsWith("/chat/completions") || x.path === "/v1/messages" || (x.path === "/api/chat" && x.body.messages.length));
  return fake;
}
