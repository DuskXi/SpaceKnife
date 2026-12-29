// The plugin's own settings: which service and model, how it is asked, what is kept. Addresses and
// keys are the program's to ask for; here is only whether they are there, and the way to them.

import { pay } from "../core/agent.js";
import { chats } from "../core/chats.js";
import { config } from "../core/config.js";
import { reserve } from "../core/context.js";
import { netProblem, Problem } from "../core/errors.js";
import { count, short, size, t } from "../core/i18n.js";
import { answerMessage, newId, SHOW, textOf } from "../core/messages.js";
import { costWords, REFERENCES, runsOn, spending, sumOf } from "../core/money.js";
import * as ollama from "../core/ollama.js";
import { prices } from "../core/prices.js";
import { factsOf, forget, goesTo, limitOf, list, listed, SERVICES } from "../core/services.js";
import { fill, h, icon, iconButton, sureButton, visible } from "./dom.js";
import { howMany } from "./history.js";
import { explain, serviceName, whoSaid } from "./problems.js";

const ABOUT = {
  ollama: () => t("模型在你自己的电脑（或局域网里的一台）上跑。标着「云端」的除外：那些由 Ollama 转给 ollama.com。"),
  claude: () => t("Anthropic 的模型，直接用它自己的接口。前面发过的内容有缓存，再发便宜很多。"),
  gemini: () => t("Google 的模型，用它兼容 OpenAI 的接口（Google 标着测试版）。"),
  openai: () => t("OpenAI，和用同一种接口的服务：DeepSeek、OpenRouter、LM Studio、vLLM、llama.cpp 等。"),
};

/** What the model may write when the connection is tested: it is paid for. */
const ONE_WORD = 500;

/** The least thinking a model can be asked for, for the test; "" where only the service knows. */
function least(by, facts) {
  const values = facts.think ?? [];
  if (!["claude", "ollama"].includes(by.service) || !values.length) return "";
  return values.find((v) => v === "off" || v === false) ?? values[0];
}

/** A model's name that can stand in a command as it is: nothing in it means something to a shell. */
const PLAIN = /^[\w][\w.\-/:]*$/;

/** What a model on the user's own machine takes with so much context, set beside what was seen of the
 *  GPU: `{ words, over, also }`. Nothing is forbidden: what doesn't fit runs slower. */
function memoryOf(facts, limit) {
  const { least, about } = config.learned.gpu ?? {};
  const kv = (n) => facts.kvPerToken * n;
  const all = facts.size + kv(limit);
  const over = about ? all > about : false;
  const words = [
    facts.measured
      ? t("这么长的上下文大约要 {n}，加上模型本身的 {m}，一共大约 {k}。", { n: size(kv(limit)), m: size(facts.size), k: size(all) })
      : t("这么长的上下文最多约要 {n}，加上模型本身的 {m}，一共最多约 {k}；载入过一次以后就按实际的算。", { n: size(kv(limit)), m: size(facts.size), k: size(all) }),
    over
      ? facts.size > about
        ? t("你的显卡上次大约放下了 {v}，光是模型就放不下：放不下的部分会放进内存，由处理器算，会慢很多。上下文越长，放进内存的越多。", { v: size(about) })
        : t("你的显卡上次大约放下了 {v}：放不下的部分会放进内存，由处理器算，会慢很多。", { v: size(about) })
      : least >= all
        ? t("你的显卡放得下。")
        : t("超过显存的部分会放进内存，由处理器算，会慢很多。"),
  ].join("");
  const some = [32_768, 131_072, 262_144].filter((n) => n <= facts.most);
  return { words, over, also: some.length > 1 ? t("上下文各要多少：{list}。", { list: some.map((n) => t("{n} 约 {size}", { n: `${n / 1024}k`, size: size(kv(n)) })).join(t("、")) }) : null };
}

export class Settings {
  /** @param on `changed()`: something was chosen; `pulling()`: a download began or ended;
   *  `cleared()`: the user wants all conversations gone */
  constructor(on) {
    this.on = on;
    /** the model that is being downloaded; "" for none */
    this.pulling = "";
    // one element for as long as the page is there: a download goes on while the rest is drawn anew,
    // and its "stop" stays
    this.getting = h("div");
    this.startDownload();
    this.element = h("div", { class: "page" });
    this.search = "";
  }

  /** Draws it all; what has to be asked first comes in when it is there. */
  async show() {
    const { service } = config.settings;
    this.testing?.abort();
    this.model = h("section");
    this.options = h("section");
    this.local = h("section");
    this.service = h("section");
    this.first = h("section");
    this.slot = null;
    this.settle();
    fill(this.element, h("h2", null, t("设置")), this.first, this.service, this.model, this.options, this.local, this.costs(), this.other(), this.data());
    void this.canShow();
    // the address it needed may have been agreed to
    if (this.unasked) void this.ask(this.unasked, false);
    await this.services();
    if (service) await this.refresh();
  }

  get by() {
    return config.by;
  }

  // ------------------------------------------------------------------ the service

  async services() {
    const { service } = config.settings;
    const kids = [];
    for (const s of Object.values(SERVICES)) {
      const on = s.id === service;
      const choose = async () => {
        if (on) return;
        await config.set({ service: s.id });
        this.search = "";
        this.on.changed();
        await this.show();
        this.element.querySelector("input[name=service]:checked")?.focus();
      };
      kids.push(h("label", { class: `choice ${on ? "on" : ""}` }, h("input", { type: "radio", name: "service", checked: on, onchange: choose }), h("span", null, h("span", { class: "strong" }, serviceName(s.id)), h("span", { class: "muted small" }, ABOUT[s.id]()))));
      if (on) kids.push(await this.access(s));
    }
    fill(this.service, h("h3", null, t("模型服务")), h("div", { role: "radiogroup", "aria-label": t("模型服务") }, kids));
    await this.says();
  }

  /** The address and the key of a service: whether they are there. */
  async access(s) {
    const [at, key] = await Promise.all([sk.endpoints.get(s.endpoint), sk.secrets.has(s.secret)]);
    this.where = h("p", { class: "muted small" });
    return h(
      "div",
      { class: "access" },
      h("div", { class: "line" }, h("span", null, t("地址")), h("span", { class: "mono" }, at ? at.host : s.fixed ? t("没有同意发过去") : t("没有填")), s.fixed && at ? null : h("button", { type: "button", class: "ghost", onclick: () => this.fill("endpoints", s.endpoint) }, at ? t("改…") : s.fixed ? t("去勾上…") : t("去填…"))),
      this.where,
      !at && s.id === "ollama" && h("p", { class: "muted small" }, t("Ollama 在自己电脑上时，地址一般是"), " ", h("span", { class: "mono" }, "http://127.0.0.1:11434"), t("。用 ollama.com 上的模型，填 https://ollama.com 和它的密钥。")),
      !at && s.id === "openai" && h("p", { class: "muted small" }, t("地址一般以 /v1 结尾，例如"), " ", h("span", { class: "mono" }, "https://api.openai.com/v1")),
      h("div", { class: "line" }, h("span", null, t("密钥")), h("span", null, key ? t("填好了，插件看不到它") : s.keyless ? t("没有填，自己电脑上的不用") : t("没有填")), h("button", { type: "button", class: "ghost", onclick: () => this.fill("secrets", s.secret) }, key ? t("改…") : t("去填…"))),
      !key && s.id === "claude" && h("p", { class: "muted small" }, t("在 platform.claude.com 创建 API 密钥，按用量计费。")),
      !key && s.id === "gemini" && h("p", { class: "muted small" }, t("在 aistudio.google.com 创建 API 密钥。")),
    );
  }

  /** Says where questions go, as far as it is known here: the program at the address may hand them on,
   *  and with Ollama's cloud models it does. */
  async says() {
    const at = await goesTo(this.by, this.facts);
    if (!at?.host || !this.where) return void this.where?.replaceChildren();
    this.where.textContent = at.cloud
      ? t("选的是云端的模型：问题和文件名由 Ollama 转给 ollama.com。")
      : { loopback: t("SpaceKnife 只把问题和文件名发给这台电脑上的这个程序；它自己会不会再发出去，看它的设置。"), lan: t("在你的局域网里，问题和文件名会发到那台设备。"), public: t("问题、工具查到的文件名、路径、大小和时间会发到这里。") }[at.reach];
  }

  /** @param what "endpoints" or "secrets" */
  async fill(what, id) {
    try {
      await sk[what].ask(id);
    } catch {
      sk.toast(t("在「设置 › 插件」里填")).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------ the model

  /** Asks the service again what it has. */
  async refresh() {
    const { service } = config.settings;
    if (!service) return;
    this.stop?.abort();
    const { signal } = (this.stop = new AbortController());
    forget();
    fill(this.model, h("h3", null, t("模型")), h("p", { class: "muted", role: "status" }, t("在问有哪些模型…")));
    try {
      await list(service, { signal });
      this.failed = null;
    } catch (e) {
      if (signal.aborted) return;
      this.failed = netProblem(e);
      delete listed[service];
    }
    this.models();
    await Promise.all([this.optionsOf(), service === "ollama" ? this.ollama() : fill(this.local)]);
  }

  models() {
    const { by } = this;
    const all = listed[by.service] ?? [];
    const rows = h("ul", { class: "models" });
    const pick = async (id) => {
      await config.set({ models: { ...config.settings.models, [by.service]: id } });
      this.on.changed();
      this.models();
      await this.optionsOf();
      this.element.querySelector(".models .on button")?.focus();
    };
    const draw = () => {
      const words = this.search.toLowerCase().split(/\s+/).filter(Boolean);
      const fits = all.filter((m) => m.chat !== false && words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)));
      const chosen = fits.find((m) => m.id === by.model);
      const shown = [...new Set([chosen, ...fits].filter(Boolean))].slice(0, 60);
      fill(
        rows,
        shown.map((m) =>
          h(
            "li",
            { class: m.id === by.model ? "on" : null },
            h(
              "button",
              { type: "button", "aria-pressed": String(m.id === by.model), onclick: () => pick(m.id) },
              h("span", { class: "name" }, m.name),
              h("span", { class: "muted small" }, [m.name !== m.id && !m.id.endsWith(m.name) ? m.id : null, m.remote ? t("云端") : m.size ? size(m.size) : null, m.params, m.context ? short(m.context) : null, m.tools === false ? t("不会用工具") : null].filter(Boolean).join(" · ")),
            ),
          ),
        ),
        fits.length > shown.length && h("li", { class: "muted small" }, t("还有 {n} 个，输入名字来找", { n: count(fits.length - shown.length) })),
        // a service may take models it doesn't list
        this.search.trim() && !all.some((m) => m.id === this.search.trim()) && h("li", null, h("button", { type: "button", onclick: () => pick(this.search.trim()) }, h("span", { class: "name" }, t("就用「{name}」", { name: this.search.trim() })))),
      );
    };
    const box = h("input", { class: "field", type: "search", placeholder: t("找模型，或者直接写名字"), "aria-label": t("找模型，或者直接写名字"), value: this.search, oninput: () => ((this.search = box.value), draw()) });
    const problem = this.failed && this.problem(this.failed);
    draw();
    this.result = h("div", { class: "checks", role: "status" });
    fill(
      this.model,
      h("div", { class: "head" }, h("h3", null, t("模型")), iconButton("refresh", t("重新问有哪些模型"), () => this.refresh())),
      by.model && h("p", null, t("在用："), h("span", { class: "strong" }, by.model)),
      problem,
      !problem && !all.length && h("p", { class: "muted" }, by.service === "ollama" ? t("Ollama 里还没有模型。在下面下载一个。") : t("它没有列出模型，直接写名字。")),
      (all.length > 6 || problem || by.service !== "ollama") && box,
      rows,
      h("div", { class: "row" }, this.tester(), h("span", { class: "muted small" }, t("会让模型答一个字，最多写 {n} token", { n: count(ONE_WORD) }))),
      this.result,
    );
  }

  problem(p) {
    const e = explain(p, this.by);
    return h("div", { class: "problem" }, h("p", { class: "strong" }, icon("warning", 14), e.title), e.help && h("p", null, e.help), whoSaid(p) && h("p", { class: "said" }, whoSaid(p)));
  }

  /** The button of the test: stops it while it runs. */
  tester() {
    const b = h("button", { type: "button", class: "ghost", onclick: () => (this.testing ? this.testing.abort() : void this.test(b)) }, t("测试连接"));
    return b;
  }

  /** Tries what an answer needs, step by step, and says how each went. */
  async test(button) {
    const { by } = this;
    const stop = (this.testing = new AbortController());
    button.textContent = t("停下");
    // (`AbortSignal.any` is not in the web view of the first macOS 14)
    const late = setTimeout(() => stop.abort(new DOMException("no answer within 10 minutes", "TimeoutError")), 10 * 60_000);
    try {
      await this.tried(by, stop.signal);
    } finally {
      clearTimeout(late);
      if (this.testing === stop) this.testing = null;
      button.textContent = t("测试连接");
    }
  }

  async tried(by, signal) {
    const s = SERVICES[by.service];
    const say = (ok, text) => this.result.append(h("p", { class: ok ? "ok" : "bad" }, icon(ok ? "check" : "warning", 14), text));
    fill(this.result, h("p", { class: "muted" }, t("在试…")));
    try {
      const found = await list(by.service, { signal }).catch((e) => {
        // no list is no reason not to answer
        if (by.service !== "ollama" && by.model && ["address", "model", "refused"].includes(e.kind)) return null;
        throw e;
      });
      fill(this.result);
      say(true, found ? t("连上了，有 {n} 个模型", { n: count(found.length) }) : t("连上了，它不列出模型"));
      if (!by.model) return say(false, t("还没有选模型"));
      forget();
      config.unlearn(by);
      const facts = await factsOf(by, { signal });
      if (facts.tools === false) say(false, t("这个模型不会用工具：每次提问前，由 SpaceKnife 先查好一些数据一起发过去，回答会粗一些"));
      const answer = answerMessage(by);
      const began = performance.now();
      const { ask } = limitOf(by, facts);
      const place = await goesTo(by, facts);
      const book = (part) => pay(null, answer, { by, place, before: 0, part });
      try {
        await s.chat({ endpoint: s.endpoint, model: by.model, system: "Answer with the single word OK.", messages: [{ id: newId(), role: "user", at: Date.now(), text: "OK?" }], tools: [], options: { ...config.options(by), temperature: null, think: least(by, facts), most: ONE_WORD }, facts, context: ask, answer, quirks: config.of(by).quirks, signal, changed: () => undefined });
        book(answer.stop === "cut");
      } catch (e) {
        if (signal.aborted || answer.parts.length) book(true);
        throw e;
      }
      // (one that thinks may have used up its few tokens before it came to a word)
      if (!textOf(answer).trim() && !answer.parts.length && answer.stop !== "length") throw new Problem("bad_answer");
      say(true, t("模型回答了，用了 {n} 秒", { n: ((performance.now() - began) / 1000).toFixed(1) }));
      if (by.service === "ollama") await this.ollama();
    } catch (e) {
      if (signal.aborted && e.name !== "TimeoutError") return void this.result.append(h("p", { class: "muted" }, t("停下了")));
      const p = netProblem(e);
      if (this.result.querySelector(".muted")) fill(this.result);
      this.result.append(this.problem(p instanceof Problem ? p : new Problem(e.name === "TimeoutError" ? "timeout" : "bug", String(e.message ?? e))));
    }
  }

  // ------------------------------------------------------------------ how it is asked

  async optionsOf() {
    const { by } = this;
    this.facts = null;
    void this.says();
    if (!by.model) return void fill(this.options);
    const facts = await factsOf(by).catch(() => null);
    this.facts = facts;
    void this.says();
    if (!facts || config.key(by) !== config.key(this.by)) return void fill(this.options);
    const o = config.options(by);
    const set = async (patch) => {
      await config.setOptions(by, patch);
      this.on.changed();
      await this.optionsOf();
    };
    const { limit, from } = limitOf(by, facts);
    const number = (value, placeholder, label, min, max, step, onchange) =>
      h("input", {
        class: "field short",
        type: "number",
        "aria-label": label,
        min,
        max,
        step,
        placeholder,
        value: value ?? "",
        onchange: (e) => {
          const n = e.target.value === "" ? null : Number(e.target.value);
          onchange(n === null || !Number.isFinite(n) ? null : Math.min(max, Math.max(min, n)));
        },
      });
    const most = facts.most ?? 10_000_000;
    const why = {
      user: t("你设的。"),
      auto: t("自动：够放工具查到的东西，又不多占显存。Ollama 自己的默认常常只有 4k，查几次就满了。"),
      service: t("按服务说的。"),
      assumed: t("服务没有说能看多长，先按 {n} 算；知道的话在这里填。", { n: short(limit) }),
    }[from];
    const memory = facts.kvPerToken && facts.size && !facts.remote ? memoryOf(facts, limit) : null;
    // what the service runs the model with now is one thing, what the model could read another
    const longest = facts.longest && by.service === "openai"
      ? t("这个服务现在按 {n} 载入这个模型；模型自己最多 {m}，要更长得在那个服务里改。", { n: short(facts.most), m: short(facts.longest) })
      : facts.most ? t("模型最多 {n}。", { n: short(facts.most) }) : "";
    const serving = by.service === "ollama" && !facts.remote && facts.serving && facts.serving < facts.most ? t("不另外说的话，Ollama 现在按 {n} 载入；这里可以设得更长。", { n: short(facts.serving) }) : "";
    const values = facts.think ?? [];
    // a value goes back as what it was: true and "true" are not the same to Ollama
    const pack = JSON.stringify;
    const price = await this.priceOf(by);
    if (config.key(by) !== config.key(this.by)) return;
    const names = { true: t("开"), false: t("关"), off: t("关"), none: t("不想"), minimal: t("最少"), low: t("少"), medium: t("中"), high: t("多"), xhigh: t("很多"), max: t("最多") };
    fill(
      this.options,
      h("h3", null, t("「{model}」怎么问", { model: by.model })),
      h("label", { class: "line" }, h("span", null, t("上下文长度（token）")), number(o.context || null, String(limit), t("上下文长度（token）"), 2048, most, 1024, (n) => set({ context: n ?? 0 }))),
      h("p", { class: "muted small" }, t("一次最多看 {n}，其中留 {m} 写回答。", { n: short(limit), m: short(reserve(limit)) }), " ", why, " ", longest, " ", serving),
      memory && h("p", { class: memory.over ? "note" : "muted small" }, memory.words),
      memory?.also && h("p", { class: "muted small" }, memory.also),
      values.length > 0 && [
        h("label", { class: "line" }, h("span", null, t("思考")), h("select", { class: "field short", onchange: (e) => set({ think: e.target.value === "" ? "" : JSON.parse(e.target.value) }) }, h("option", { value: "", selected: o.think === "" }, facts.thinkDefault != null ? t("默认（{v}）", { v: names[facts.thinkDefault] ?? facts.thinkDefault }) : t("默认")), values.map((v) => h("option", { value: pack(v), selected: pack(o.think) === pack(v) }, names[v] ?? String(v))))),
        ["openai", "gemini"].includes(by.service) && h("p", { class: "muted small" }, t("不是每个模型都认；不认的会自动不带。")),
      ],
      facts.temperature !== false && h("label", { class: "line" }, h("span", null, t("温度")), number(o.temperature, t("默认"), t("温度"), 0, 2, 0.1, (n) => set({ temperature: n }))),
      h("label", { class: "line" }, h("span", null, t("画图")), h("select", { class: "field short", onchange: (e) => set({ charts: e.target.value }) }, [["", t("主动")], ["model", t("需要时")], ["auto", t("查完就画")], ["off", t("不画")]].map(([v, name]) => h("option", { value: v, selected: o.charts === v, disabled: v === "model" && facts.tools === false }, name)))),
      h("p", { class: "muted small" }, t("图里的数字都来自扫描，不是模型写的。主动：请它分析、看看时，自己出一组图；需要时：看问题要不要，一般一张。查完就画：由插件按查到的结果画一张固定的，自己电脑上的小模型和不会用工具的总是这样。")),
      by.service === "ollama" && !facts.remote && h("label", { class: "line" }, h("span", null, t("答完后留在内存里")), h("select", { class: "field short", onchange: (e) => set({ keep: e.target.value }) }, [["", t("默认（5 分钟）")], ["1m", t("1 分钟")], ["30m", t("30 分钟")], ["2h", t("2 小时")], ["-1m", t("一直")]].map(([v, name]) => h("option", { value: v, selected: o.keep === v }, name)))),
      price,
    );
  }

  // ------------------------------------------------------------------ Ollama's models

  async ollama() {
    const at = "ollama";
    if (this.failed) return void fill(this.local);
    const [version, loaded, place] = await Promise.all([ollama.version(at).catch(() => ""), ollama.loaded(at).catch(() => []), sk.endpoints.get(at)]);
    if (config.settings.service !== "ollama") return void fill(this.local);
    const all = listed.ollama ?? [];
    const here = all.filter((m) => !m.remote);
    const free = async (id) => {
      try {
        await ollama.unload(at, id);
      } catch (e) {
        sk.toast(explain(netProblem(e), this.by).title).catch(() => undefined);
      }
      await this.ollama();
    };
    fill(
      this.local,
      h("div", { class: "head" }, h("h3", null, version ? `Ollama ${version}` : "Ollama"), iconButton("refresh", t("再看一次"), () => this.ollama())),
      h("h4", null, t("载入了的")),
      loaded.length
        ? h(
            "ul",
            { class: "loaded" },
            loaded.map((m) => {
              const part = m.size ? m.vram / m.size : 0;
              return h(
                "li",
                null,
                h("div", { class: "line" }, h("span", { class: "strong" }, m.id), h("button", { type: "button", class: "ghost", title: t("别的程序也在用它的话，下次要重新载入"), onclick: () => free(m.id) }, m.vram ? t("释放显存") : t("释放内存"))),
                h("p", { class: "muted small" }, [t("占 {n}", { n: size(m.size) }), part >= 0.99 ? t("全在显存里") : part > 0 ? t("{n}% 在显存里", { n: Math.round(part * 100) }) : t("全在内存里"), m.context && t("上下文 {n}", { n: short(m.context) }), m.until && (m.until - Date.now() > 365 * 864e5 ? t("一直留着") : t("{time} 释放", { time: new Date(m.until).toLocaleTimeString(undefined, { timeStyle: "short" }) }))].filter(Boolean).join(" · ")),
                part < 0.99 && h("p", { class: "note" }, t("有一部分在内存里，由处理器算，会慢很多。换小一点的模型，或者把上下文设短一些，能全放进显存就快了。")),
              );
            }),
          )
        : h("p", { class: "muted" }, t("现在没有。提问时 Ollama 自己载入。")),
      h("h4", null, t("磁盘上的")),
      h("p", { class: "muted small" }, t("{n} 个模型，共 {size}。", { n: here.length, size: size(here.reduce((n, m) => n + m.size, 0)) }), here.length ? ` ${place?.reach === "loopback" ? t("要删掉哪个，在终端里运行下面的命令。") : t("要删掉哪个，到运行 Ollama 的那台电脑上，在终端里运行下面的命令。")}` : ""),
      here.length > 0 && h("details", null, h("summary", null, t("各占多少，怎么删")), h("ul", { class: "disk" }, [...here].sort((a, b) => b.size - a.size).map((m) => h("li", null, h("span", { class: "mono" }, size(m.size)), PLAIN.test(m.id) ? h("code", null, `ollama rm ${m.id}`) : h("span", { class: "muted" }, t("{name}：名字里有特别的字符，不写命令", { name: visible(m.id) })))))),
      h("div", null, h("h4", null, t("下载模型")), (this.slot = h("div"))),
    );
    this.settle();
  }

  /** Where the download stands: at the top of the page while one goes on, whatever else the page shows
   *  or can't show; else with Ollama's models. */
  settle() {
    (this.pulling ? this.first : this.slot)?.append(this.getting);
  }

  /** Downloading a model: the user writes its name, sees how large it is, and says yes. */
  startDownload(name = "", said = null) {
    this.unasked = "";
    const input = h("input", { class: "field", type: "text", value: name, spellcheck: "false", placeholder: "qwen3:8b", "aria-label": t("模型的名字") });
    const go = () => {
      const n = input.value.trim();
      if (/^[\w.\-/:]{1,200}$/.test(n)) void this.ask(n);
      else input.focus();
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), go()));
    fill(this.getting, said, h("div", { class: "row" }, input, h("button", { type: "button", class: "ghost", onclick: go }, t("下载…"))), h("p", { class: "muted small" }, t("名字和大小在 ollama.com/library 上查。选标着 tools 的，才会自己查扫描。")));
  }

  /** @param mine the user asked for this just now: the focus goes along */
  async ask(name, mine = true) {
    const box = this.getting;
    this.unasked = "";
    fill(box, h("p", { class: "muted", role: "status" }, t("在看它有多大…")));
    let size_ = null;
    try {
      size_ = await ollama.sizeOf(name, { signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      const p = netProblem(e);
      if (p.kind === "model" || p.status === 404) {
        return this.startDownload(name, h("p", { class: "note", role: "alert" }, t("Ollama 的模型库里没有 {name}。看一下名字和冒号后面的部分。", { name })));
      }
      // it can't be asked: said below, and the user goes and looks
      if (p.kind === "address_missing") this.unasked = name;
    }
    fill(
      box,
      h(
        "div",
        { class: "card" },
        h("p", { class: "strong" }, t("下载 {name}？", { name })),
        size_
          ? h("p", null, t("要下载 {size}，之后一直占着这么多磁盘，直到你删掉它。随时可以停。", { size: size(size_) }))
          : this.unasked
            ? h("p", null, t("它有多大要问 Ollama 的模型库，那个地址还没有勾上；勾上以后只把模型的名字发过去。不想勾的话，先在 ollama.com/library 上看清大小：模型常有几 GB 到几十 GB，下载后一直占着磁盘，直到你删掉它。"))
            : h("p", null, t("查不到它有多大。模型常有几 GB 到几十 GB，下载后一直占着磁盘，直到你删掉它。先在 ollama.com/library 上看清大小；开始以后这里会写出总大小，随时可以停。")),
        h("div", { class: "row" }, h("button", { type: "button", class: "primary", onclick: () => this.pull(name) }, t("开始下载")), this.unasked && h("button", { type: "button", class: "ghost", onclick: () => this.fill("endpoints", "ollama-library") }, t("去勾上…")), h("button", { type: "button", class: "ghost", onclick: () => this.startDownload(name) }, t("取消"))),
      ),
    );
    if (mine) box.querySelector(".ghost").focus();
  }

  async pull(name) {
    this.unasked = "";
    const stop = new AbortController();
    this.pulling = name;
    this.settle();
    this.first?.scrollIntoView({ block: "nearest" });
    this.on.pulling();
    const bar = h("span", { style: "width:0" });
    const words = h("p", { class: "muted small", role: "status" }, t("在准备…"));
    fill(this.getting, h("div", { class: "card" }, h("p", { class: "strong" }, t("在下载 {name}", { name })), h("span", { class: "bar wide" }, bar), words, h("div", { class: "row" }, h("button", { type: "button", class: "ghost", onclick: () => stop.abort() }, t("停下")))));
    let drawn = 0;
    try {
      await ollama.pull("ollama", name, {
        signal: stop.signal,
        progress: ({ total, done }) => {
          if (!total || (performance.now() - drawn < 250 && done < total)) return;
          drawn = performance.now();
          bar.style.width = `${(done / total) * 100}%`;
          words.textContent = t("{done} / {total}（要占这么多磁盘）", { done: size(done), total: size(total) });
        },
      });
      sk.toast(t("{name} 下载好了", { name })).catch(() => undefined);
      this.startDownload("", h("p", { class: "note" }, t("{name} 下载好了", { name })));
      this.pulling = "";
      this.settle();
      if (config.settings.service === "ollama" && this.model) await this.refresh();
    } catch (e) {
      const p = netProblem(e);
      this.startDownload(name, stop.signal.aborted ? h("p", { class: "note" }, t("停下了。下载了一部分的留在 Ollama 里，再下载同一个会接着下。")) : this.problem(p instanceof Problem ? p : new Problem("bug", String(e.message ?? e))));
    } finally {
      this.pulling = "";
      this.settle();
      this.on.pulling();
    }
  }

  // ------------------------------------------------------------------ the rest

  other() {
    const extra = h("textarea", { class: "field", rows: "3", maxlength: "4000", "aria-label": t("附加说明"), placeholder: t("例如：我是摄影师，照片大多是原片。比较几项的时候用表格。"), value: config.settings.extra, onchange: () => config.set({ extra: extra.value }) });
    const views = h("select", { class: "field short", onchange: () => config.set({ views: views.value }) }, [["own", t("自己来")], ["asked", t("我让它时")], ["never", t("不要")]].map(([v, name]) => h("option", { value: v, selected: config.settings.views === v }, name)));
    this.views = h("div", { hidden: true }, h("label", { class: "line" }, h("span", null, t("让它切换视图")), views), h("p", { class: "muted small" }, t("放大到一个文件夹、换成火焰图、标出几项、指出界面上的一处。每次都写明是它动的，点「换回来」就回到原样；你正在用那边时它不动。它按不了任何按钮。")));
    return h("section", null, h("h3", null, t("附加说明")), h("p", { class: "muted small" }, t("每次提问都带上，告诉模型你的情况和习惯。它只是一句话，不能保护文件：模型可能不照做。")), extra, this.views);
  }

  /** Whether the program can change the view at all: only then there is something to choose. */
  async canShow() {
    const tools = await sk.tools.list().catch(() => []);
    this.views.hidden = !tools.some((x) => x.name === SHOW);
    if (this.views.hidden) fill(this.views);
  }

  // ------------------------------------------------------------------ costs

  costs() {
    const box = h("section");
    const draw = () => {
      const on = h("input", { type: "checkbox", checked: config.settings.money, onchange: async () => (await config.set({ money: on.checked }), this.on.changed(), await this.show()) });
      const list = prices.list;
      const month = spending.of(spending.months[spending.now()]);
      const earlier = Object.keys(spending.months).filter((m) => m !== spending.now()).sort().reverse();
      const line = (cls, of, value) => h("li", { class: cls }, h("span", { class: "of" }, of), h("span", { class: "value" }, value));
      const each = (e) => line(null, [h("bdi", null, visible(e.model)), h("bdi", { class: "muted small" }, visible(e.host))], [costWords(e) || t("不知道价格"), h("span", { class: "muted small" }, t("{n} 次请求，{m} token", { n: count(e.asked), m: short(e.input + e.output) }))]);
      const table = (rows) => h("ul", { class: "disk spent" }, rows.map(each), line("strong", t("合计"), costWords(sumOf(rows)) || "—"));
      fill(
        box,
        h("h3", null, t("花费")),
        h("label", { class: "check" }, on, h("span", null, t("算每次回答花了多少"), h("span", { class: "muted small" }, t("在线的按价目表算，跑在你自己机器上的算省了多少。只存在这台电脑上，不发给模型，也不发给别人。")))),
        config.settings.money && [
          month.length ? [h("h4", null, t("这个月")), table(month)] : h("p", { class: "muted small" }, t("这个月还没有问过。")),
          earlier.length > 0 && h("details", null, h("summary", null, t("以前的月份")), earlier.map((m) => [h("h4", null, m), table(spending.of(spending.months[m]))])),
          h("p", { class: "muted small" }, t("以服务商的账单为准；有免费额度或套餐时实际会更少。以前的不重算，按当时的价格留着。")),
          Object.keys(spending.months).length > 0 && sureButton(t("清零…"), { text: t("把这些合计都清掉？"), yes: t("清掉"), no: t("取消") }, async () => (await spending.clear(), draw())),
          h("label", { class: "line" }, h("span", null, t("本机的模型，和谁比")), h("select", { class: "field wide", onchange: (e) => config.set({ reference: e.target.value }) }, REFERENCES.filter(([id]) => prices.named(id)).map(([id, name]) => h("option", { value: id, selected: config.settings.reference === id }, name)))),
          h("h4", null, t("价目表")),
          h("div", { class: "line" }, h("span", null, t("来自 models.dev，{date}，{n} 个型号", { date: list.date, n: count(prices.count(list)) })), this.syncer(draw)),
          this.synced && h("p", { class: "note", role: "status" }, this.synced),
          h("p", { class: "muted small" }, t("点「同步…」才联网，别的时候都不去取。只取一份公开的价目表，不带你的任何内容；对方看得到你的 IP。")),
          prices.fetched && h("button", { type: "button", class: "ghost", onclick: async () => (await prices.restore(), (this.synced = t("换回了插件自带的那份。")), draw()) }, t("换回自带的那份")),
        ],
      );
    };
    draw();
    return box;
  }

  /** The button that fetches the price list; stops it while it runs. */
  syncer(draw) {
    if (this.syncing) return h("button", { type: "button", class: "ghost", onclick: () => this.syncing.abort() }, t("停下"));
    return h("button", {
      type: "button",
      class: "ghost",
      onclick: async () => {
        const stop = (this.syncing = new AbortController());
        this.synced = t("在取…");
        draw();
        try {
          const d = await prices.sync({ signal: stop.signal });
          this.synced = d.changed || d.added || d.gone ? t("取好了：{a} 个型号的价变了，新增 {b} 个，少了 {c} 个。", { a: count(d.changed), b: count(d.added), c: count(d.gone) }) : t("取好了，和原来的一样。");
        } catch (e) {
          const p = netProblem(e);
          if (stop.signal.aborted) this.synced = t("停下了，还用原来那份。");
          else if (p.kind === "address_missing") this.synced = [h("p", null, t("models.dev 的地址还没有勾上。勾好回来再点一次。")), h("button", { type: "button", class: "ghost", onclick: () => this.fill("endpoints", "prices") }, t("去勾上…"))];
          else this.synced = t("没有取成，还用原来那份：{why}", { why: p.kind === "bad_answer" ? t("取回来的不是认得的价目表") : { unreachable: t("连不上 models.dev"), timeout: t("等得太久"), permission: t("插件现在不能联网") }[p.kind] ?? (p.detail || String(e?.message ?? e)) });
        } finally {
          this.syncing = null;
          draw();
        }
      },
    }, t("同步…"));
  }

  /** The user's own price for the model, and whether a local address really is their machine. */
  async priceOf(by) {
    const place = await goesTo(by, this.facts);
    if (!config.settings.money || !place?.host || place.cloud === undefined) return null;
    const local = ["loopback", "lan"].includes(place.reach) && !place.cloud;
    const again = async () => (this.on.changed(), await this.optionsOf());
    const mine = h("input", { type: "checkbox", checked: config.settings.mine.includes(place.host), onchange: async () => (await config.set({ mine: [...config.settings.mine.filter((x) => x !== place.host), ...(mine.checked ? [place.host] : [])] }), await again()) });
    const asks = local && by.service === "openai" && h("label", { class: "check" }, mine, h("span", null, t("这个地址上的模型就跑在那台机器上"), h("span", { class: "muted small" }, t("勾上就算省了多少钱。它要是把问题转给在线的服务，就别勾：插件看不出来。"))));
    if (runsOn(by, place) === "own") return asks || null;
    const key = `${place.host} ${by.model}`;
    const own = config.settings.prices[key];
    const known = prices.of(place.host, by.model);
    const NAMES = [t("输入"), t("输出"), t("从缓存读"), t("写进缓存")];
    const listed = !own && known?.row;
    const boxes = NAMES.map((name, i) => h("label", { class: "line" }, h("span", null, name), h("input", { class: "field short", type: "number", min: 0, max: 10000, step: "any", "aria-label": name, value: own?.[i] ?? "", placeholder: listed?.[i] != null ? String(listed[i]) : i > 1 ? t("和输入一样") : "" })));
    const save = async () => {
      const four = boxes.map((b) => b.querySelector("input").value).map((v) => (v === "" || !(Number(v) >= 0) ? null : Math.min(10_000, Number(v))));
      const { [key]: _, ...rest } = config.settings.prices;
      // (input and output at least, or it is no price)
      if (four.every((n) => n === null)) await config.set({ prices: rest });
      else if (four[0] === null || four[1] === null) return;
      else await config.set({ prices: { ...rest, [key]: four } });
      await again();
    };
    for (const b of boxes) b.querySelector("input").addEventListener("change", save);
    return [asks, h("details", { open: !known }, h("summary", null, t("价格（每百万 token，美元）")), h("p", { class: "muted small" }, own ? t("按你填的算。都清空就用价目表的。") : known ? t("按 {date} 的价目表。填了就用你的。", { date: known.date }) : t("价目表里没有这个地址上的这个型号，不猜。知道的话可以自己填。")), boxes)];
  }

  data() {
    return h(
      "section",
      null,
      h("h3", null, t("数据")),
      h("p", null, t("发给模型的：你的问题；提问时在看的文件夹、选中的项和过滤式；工具查到的文件名、路径、大小和时间，可能还有这台电脑有哪些盘、以前的扫描、删除篮里有什么（包括你自己放的）；这个对话前面的内容；你写的附加说明。不发文件的内容。")),
      h("p", null, t("存在这台电脑上的：{chats}，占 {size}。密钥由 SpaceKnife 保管，插件看不到；它在程序的设置页写明存在哪。", { chats: howMany(), size: size(chats.bytes()) })),
      Object.keys(spending.months).length > 0 && h("p", null, t("另外还存着每个月花费的合计：用过哪些地址和型号、各请求几次。清空对话不会清掉它，在上面「花费」里点「清零…」。")),
      h("p", { class: "muted small" }, t("AI 会出错，文件名里也可能有人写了骗它的话。它给的是建议，删不删由你决定，删之前自己看一眼。")),
      chats.list.length > 0 && sureButton(t("清空全部对话…"), { text: t("全部删掉？找不回来。"), yes: t("清空"), no: t("取消") }, () => this.on.cleared()),
    );
  }
}
