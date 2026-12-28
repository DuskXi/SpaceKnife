// What went wrong, in the user's words: what it is, and what they can do about it.

import { t, short } from "../core/i18n.js";


export const serviceName = (id) => (id === "openai" ? t("OpenAI 兼容服务") : ({ ollama: "Ollama", claude: "Claude", gemini: "Gemini" }[id] ?? id));

/** What a place questions go to (services.js, goesTo) is called. */
export const placeName = (by, place) => (place?.cloud ? t("Ollama 的云端（ollama.com）") : by.service === "openai" || by.service === "ollama" ? `${serviceName(by.service)}${place?.host ? ` (${place.host})` : ""}` : serviceName(by.service));

/** The words that came with a problem, and whose they are; "" for none worth showing. */
export function whoSaid(p) {
  if (!p.detail || ["permission", "address_missing", "no_model", "moved"].includes(p.kind)) return "";
  // (these come from the program, which sends the requests, not from the service)
  const ours = ["net_refused", "unreachable", "timeout", "too_large", "too_many", "bug", "bad_answer"].includes(p.kind);
  return ours ? t("详情：{text}", { text: p.detail }) : t("对方说：{text}", { text: p.detail });
}

/** `{ title, help, actions }`; actions: "send_on", "ask_new", "address", "key", "model", "settings", "retry", "summarise",
 *  "new". `p`: `{ kind, detail, status, wait, used, limit }`; `by`: `{ service, model }`. */
export function explain(p, by) {
  const local = by.service === "ollama";
  const fixed = by.service === "claude" || by.service === "gemini"; // the address is not the user's
  const name = serviceName(by.service);
  const model = by.model;
  const of = (title, help, ...actions) => ({ title, help, actions });
  switch (p.kind) {
    case "permission":
      return of(t("插件现在不能联网"), t("「联网」这项权限关着。要用的话，在 SpaceKnife 的「设置 › 插件」里打开；对话都还在。"), "retry");
    case "address_missing":
      return fixed
        ? of(t("还没有同意发到 {name}", { name }), t("在 SpaceKnife 的「设置 › 插件」里勾上它的地址，再试一次。"), "address", "retry")
        : of(t("还没有填 {name} 的地址", { name }), t("地址在 SpaceKnife 的设置里填，插件改不了它。"), "address");
    case "moved":
      return of(t("这个对话前面的内容也会发给 {name}", { name: placeName(by, p.place) }), t("里面有查到的文件名和路径。现在什么都还没有发过去，由你决定。"), "send_on", "ask_new");
    case "no_model":
      return of(t("还没有选模型"), t("先选一个服务和一个模型。"), "settings");
    case "no_key":
      return of(t("没有 {name} 的密钥", { name }), t("什么都没有发过去。密钥在 SpaceKnife 的「设置 › 插件」里填，插件看不到它；填过又没了的，或者没有输入解锁口令的，也算没有。"), "key", "retry");
    case "key":
      return of(t("{name} 不认这个密钥", { name }), local ? t("在自己电脑上的 Ollama 不用密钥；ollama.com 上的模型要。") : t("密钥没有填、填错了，或者已经作废。重新填一次。"), "key", "retry");
    case "money":
      return of(t("账户的额度用完了"), t("{name} 说这个账户没有余额，或者超过了设定的用量。要到它的网站上处理。", { name }), "retry");
    case "forbidden":
      return of(t("{name} 不让用", { name }), t("这个密钥没有权限用这个模型或这个功能，或者所在的地区不支持。"), "model", "retry");
    case "model":
      return of(t("没有「{model}」这个模型", { model }), local ? t("这台电脑上的 Ollama 里没有它：换一个，或者先下载。") : t("名字写错了，或者这个账户用不了它。"), "model");
    case "address":
      if (fixed) return of(t("{name} 的接口和插件认识的不一样了", { name }), t("插件可能要更新。"), "retry");
      return of(t("这个地址上没有找到 {name} 的接口", { name }), local ? t("地址要填到端口为止，例如 http://127.0.0.1:11434，后面不带 /v1 或 /api。") : t("多数服务的地址以 /v1 结尾，例如 https://api.openai.com/v1；后面不要带 /chat/completions。"), "address", "retry");
    case "redirect":
      return fixed ? of(t("对方要转到别的地址，没有跟过去"), t("插件可能要更新。"), "retry") : of(t("对方要转到别的地址，没有跟过去"), t("插件只去你填的那个地址。要是服务搬了家，把新地址填进设置。"), "address");
    case "net_refused":
      return of(t("SpaceKnife 没有放行这个请求"), t("地址现在指向的地方和你同意时的不一样，或者不能这样访问。看一下填的地址。"), "address", "retry");
    case "unreachable":
      return local
        ? of(t("连不上 Ollama"), t("它没有在运行，或者地址不对。启动 Ollama 再试；没有装的话，从 ollama.com 下载。"), "retry", "address")
        : fixed
          ? of(t("连不上 {name}", { name }), t("网络断了、这里访问不了它，或者对方出了故障。"), "retry")
          : of(t("连不上 {name}", { name }), t("网络断了、地址不对，或者对方出了故障。"), "retry", "address");
    case "timeout":
      return local
        ? of(t("等了很久，Ollama 没有回应"), t("多半是模型还在载入：它可能已经载入好了，再试一次。大模型第一次载入要几分钟；换小一点的模型，或者把上下文设短一些会快。"), "retry", "settings")
        : of(t("等了很久，没有回应"), t("对方太忙，或者网络不通。"), "retry");
    case "rate":
      return of(t("问得太快了"), p.wait ? t("{name} 要你过 {n} 秒再试。", { name, n: Math.ceil(p.wait) }) : t("{name} 限制了一段时间里能问多少。过一会儿再试。", { name }), "retry");
    case "busy":
      return of(t("{name} 现在太忙", { name }), t("过一会儿再试。"), "retry");
    case "memory":
      return of(t("内存不够，载入不了这个模型"), t("别的程序占着显存或内存时也会这样：先关掉它们再试。不行就换小一点的模型，或者把上下文设短一些。"), "retry", "model", "settings");
    case "crashed":
      return of(t("Ollama 里运行模型的那个程序退出了"), t("多半是显存或内存不够。关掉占着显存的程序再试；不行就换小一点的模型，或者把上下文设短一些。"), "retry", "model", "settings");
    case "too_long":
    case "full":
      return of(
        t("这个对话装不下了"),
        p.limit ? t("模型一次最多看 {limit} token，这次要发的已经超过了。把前面的内容压缩成一份摘要就能接着问；原来的对话还留在这里给你看。", { limit: short(p.limit) }) : t("要发的内容超过了模型一次能看的长度。把前面的内容压缩成一份摘要就能接着问；原来的对话还留在这里给你看。"),
        "summarise",
        "new",
      );
    case "too_small":
      return of(t("上下文太短，一个问题都装不下"), t("现在设的是 {limit} token，光是工具的说明和问题就要 {used}。把上下文设长一些，或者换一个模型。", { limit: short(p.limit ?? 0), used: short(p.used ?? 0) }), "settings", "retry");
    case "too_large":
      return of(t("回答太长，收不下了"), t("一次回答最多 32 MB。"), "retry");
    case "too_many":
      return of(t("同时在问的太多了"), t("等别的对话答完，再试一次。"), "retry");
    case "unanswered":
      return of(t("这个问题没有收到回答"), t("还没有答，面板或程序就关掉了。"), "retry");
    case "cut":
      return of(t("回答没有收完，连接就断了"), t("上面是收到的部分。"), "retry");
    case "bad_answer":
      return of(t("对方的回答看不懂"), t("它没有按 {name} 的格式回答。看一下地址和服务对不对得上。", { name }), "retry", "settings");
    case "nothing":
      return of(t("还没有可以压缩的内容"), "", "new");
    case "server":
      return of(t("{name} 出错了", { name }), t("是对方的错误，过一会儿再试。"), "retry");
    case "refused":
      return of(t("{name} 没有接受这个请求", { name }), "", "retry", "settings");
    default:
      return of(t("插件自己出错了"), "", "retry");
  }
}
