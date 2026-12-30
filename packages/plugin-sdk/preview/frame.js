// The window around the page: what the user of SpaceKnife can do to a plugin, done with a few buttons,
// and a list of what the page has asked for.
import { createProgram } from "/__sk/program.js";

const $ = (id) => document.getElementById(id);
const zh = navigator.language.startsWith("zh");
const say = (en, cn) => (zh ? cn : en);
const key = document.documentElement.dataset.key;
const frame = $("page");

const plugin = await (await fetch("/__sk/plugin.json")).json();
const { manifest, needs, mine } = plugin;
document.title = manifest.name;
$("name").textContent = manifest.name;
$("log-title").textContent = say("What the page has asked for", "页面要过的东西");
$("stop").textContent = say("Stop", "停下");

const asked = (manifest.permissions ?? []).map((p) => p.use);
const allowed = new Set(asked);
const settings = Object.fromEntries((manifest.settings ?? []).map((s) => [s.key, s.default]));
const store = new Map(); // stays when the page is loaded again
let context = { language: zh ? "zh-CN" : "en", theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", scan: null };

/** What the page did; the newest is above. */
function log(what, more = "", wrong = false) {
  const line = document.createElement("li");
  line.classList.toggle("wrong", wrong);
  const name = document.createElement("b");
  name.textContent = what;
  line.append(name, ` ${more}`);
  $("log").prepend(line);
  while ($("log").childElementCount > 200) $("log").lastElementChild.remove();
  return line;
}

async function tool(name, args, signal) {
  const began = performance.now();
  const line = log(name, JSON.stringify(args));
  const r = await (await fetch("/__sk/tool", { method: "POST", headers: { "content-type": "application/json", "x-sk": key }, body: JSON.stringify({ name, args }), signal })).json();
  line.append(` · ${Math.round(performance.now() - began)} ms`);
  if ("ok" in r) return r.ok;
  line.classList.add("wrong");
  line.append(` · ${r.error}`);
  throw new Error(r.error);
}

function happened(h) {
  if ("busy" in h) {
    const { text, detail, done, total, stop } = h.busy ?? {};
    $("busy").hidden = !h.busy;
    $("busy-text").textContent = [text, detail].filter(Boolean).join(" · ");
    $("stop").hidden = !stop;
    const bar = $("busy").querySelector(".sk-progress");
    bar.toggleAttribute("aria-valuenow", !!total);
    bar.firstElementChild.style.width = total ? `${(100 * done) / total}%` : "";
  } else if (h.file) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([h.file.text], { type: "text/plain" }));
    a.download = h.file.name;
    a.textContent = h.file.name;
    log("sk.files.save").append(a);
  } else if (h.tool) {
    if (program.own.includes(h.tool)) log(h.tool, JSON.stringify(h.args)); // (`tool` tells of the others)
  } else for (const [what, how] of Object.entries(h)) log(what, JSON.stringify(how));
}

// ------------------------------------------------------------------ the page

let program = null;
let page = 0; // its number: what an earlier one asked for isn't answered to this one
addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow || e.origin !== location.origin || !e.data?.page) return;
  if (e.data.page !== page) {
    page = e.data.page;
    const to = page;
    happened({ busy: null });
    program = createProgram({
      tool,
      needs,
      happened,
      settings,
      store,
      context: { ...context, plugin: { id: manifest.id, version: manifest.version }, app: { version: "0.3.8" } },
      permissions: allowed,
      send: (message) => to === page && frame.contentWindow.postMessage({ page: to, message }, location.origin),
    });
  }
  program.receive(e.data.message);
});
// only now: a small page is there at once, and what it asks before anybody listens is lost for good
frame.src = "/";
$("stop").onclick = () => program?.emit("stop");

const change = (more) => {
  context = { ...context, ...more };
  document.documentElement.dataset.theme = context.theme;
  program?.change(more);
};

/** One of a few, as buttons. */
function choice(id, all, first, chosen) {
  const buttons = all.map(([value, text]) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.onclick = () => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === b));
      chosen(value);
    };
    if (value === first) queueMicrotask(b.onclick);
    return b;
  });
  $(id).append(...buttons);
}
choice("theme", [["light", say("Light", "浅色")], ["dark", say("Dark", "深色")]], context.theme, (theme) => change({ theme }));
choice("language", [["en", "English"], ["zh-CN", "中文"]], context.language, (language) => change({ language }));
const tab = manifest.page?.opens?.[0] === "tab";
choice("wide", [["panel", say("Panel", "侧栏")], ["tab", say("Tab", "整页")]], tab ? "tab" : "panel", (w) => ($("place").className = w));

$("commands").append(
  ...(manifest.commands ?? []).map((c) => {
    const b = document.createElement("button");
    b.className = "sk-button sk-small";
    b.textContent = c.title;
    b.onclick = () => program?.emit("command", { id: c.id });
    return b;
  }),
);
$("may").append(
  ...asked.map((p) => {
    const row = document.createElement("label");
    const on = document.createElement("button");
    on.className = "sk-switch";
    on.setAttribute("role", "switch");
    on.setAttribute("aria-checked", "true");
    on.onclick = () => {
      const now = allowed.has(p);
      allowed[now ? "delete" : "add"](p);
      program?.[now ? "deny" : "allow"](p);
      on.setAttribute("aria-checked", String(!now));
      program?.change({});
    };
    row.append(p, on);
    return row;
  }),
);

// ------------------------------------------------------------------ the scan the user is looking at

const pick = $("scan");
const none = new Option(say("No scan is open", "没有打开扫描"), "");
pick.append(none);
async function look(path) {
  if (!path) return change({ scan: null });
  const scan = await tool("open_snapshot", { path });
  change({ scan: { scan_id: scan.scan_id, folder: scan.roots[0], selected: "", filter: "", filter_syntax: "skf" } });
}
pick.onchange = () => look(pick.value).catch(() => {});
try {
  const { snapshots } = await tool("list_snapshots", {});
  pick.append(...snapshots.map((s) => new Option(`${s.roots.join(", ")} · ${new Date(s.saved).toLocaleDateString()} · ${s.size_on_disk_text}`, s.path)));
  if (!mine && snapshots.length) {
    pick.value = snapshots[0].path;
    await look(pick.value);
  }
} catch {
  // it is in the list, with the reason
}
