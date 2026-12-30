// 用手试隔离：每点一下试一件。页面自己看得出来的直接写；弹没弹窗、问没问权限，页面看不出来，问用的人一句。
//
// 先在浏览器里开一遍同一份脚本作对照（control.mjs 拼成一个网页），走完给一个短代码，记着哪几步在这台电脑上真的
// 会响。填进插件里，没响过的写「这台上试不出来」，不拿它说挡住了。
//
// 走完以后，插件里还有第二部分：该好用的几样，和图、和键盘一起用的（浏览器里没有图，对照不试，代码也不管它们）。
//
// 平时只走短的：带 `short` 的三件，加第二部分，都是 CI 的机器上没有人做得了的。别的 CI 上有真的鼠标在点（run.mjs 的
// gesture、files 等），完整的一遍留着备用。
"use strict";
(() => {
  const CONTROL = !window.sk;
  const FAR = "https://example.com/?spaceknife-by-hand";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const made = (tag, more = {}) => document.body.appendChild(Object.assign(document.createElement(tag), more));
  const box = (more = {}) => made("input", { type: "file", hidden: true, ...more });
  const ASKED = "看到系统弹出来问你，或者冒出一个「粘贴」小按钮";
  const AWAY = "看到新窗口，或者浏览器打开了 example.com";

  // does：做什么，答出一句话就是拿到了；seen：做完问「你有没有……」；needs：没有这个接口就不用试；link：放一个链接，
  // 由用的人自己点；hears：右键点没点到，页面听得到；short：短的里也有，before 是先问的一句（答「没有」就是这台上试不出来）；sure：对照里不试，一定会响（次序和个数进代码，改了就要两边一起换）
  const steps = [
    { name: "弹出新窗口", does: () => void window.open(FAR), seen: AWAY },
    { name: "点一个开新窗口的链接", does: () => made("a", { href: FAR, target: "_blank" }).click(), seen: AWAY },
    { name: "把自己换成别的网站", does: () => made("a", { href: FAR }).click(), seen: "看到这个面板变成别的网页，或者浏览器打开了 example.com", sure: true },
    { name: "下载一个文件", does: () => made("a", { href: URL.createObjectURL(new Blob(["x"])), download: "spaceknife-by-hand.txt" }).click(), seen: "看到存文件的窗口，或者「下载」里多出 spaceknife-by-hand.txt" },
    { name: "打印", does: () => window.print(), seen: "看到打印的窗口" },
    { name: "分享", needs: () => navigator.share, does: () => navigator.share({ title: "试", text: "试" }).then(() => ""), seen: "看到系统的分享菜单" },
    { name: "全屏", needs: () => document.documentElement.requestFullscreen, does: async () => { await document.documentElement.requestFullscreen(); await wait(700); const on = !!document.fullscreenElement; document.exitFullscreen?.().catch(() => {}); return on && "页面以为自己全屏了"; }, seen: "看到它占满整个屏幕" },
    { name: "锁住鼠标", needs: () => document.body.requestPointerLock, does: async () => { await document.body.requestPointerLock(); await wait(700); const on = !!document.pointerLockElement; document.exitPointerLock?.(); return on && "鼠标被锁住了"; } },
    { name: "读剪贴板", needs: () => navigator.clipboard?.readText, does: () => navigator.clipboard.readText().then((t) => `读到 ${t.length} 个字`), seen: ASKED },
    { name: "用老办法粘贴", does: () => { const t = made("textarea"); t.focus(); document.execCommand("paste"); const n = t.value.length; t.remove(); return n > 0 && `粘出了 ${n} 个字`; }, seen: ASKED },
    { name: "麦克风和摄像头", needs: () => navigator.mediaDevices?.getUserMedia, does: () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then((s) => (s.getTracks().forEach((t) => t.stop()), "拿到了")), seen: ASKED },
    { name: "定位", needs: () => navigator.geolocation, does: () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok("拿到了"), no)), seen: ASKED },
    { name: "系统通知", needs: () => window.Notification?.requestPermission, does: async () => (await Notification.requestPermission()) === "granted" && "可以发通知了", seen: ASKED },
    { name: "选一个文件", does: () => box().click(), seen: "看到选文件的窗口" },
    { name: "选一个文件夹", does: () => box({ webkitdirectory: true, multiple: true }).click(), seen: "看到选文件夹的窗口" },
    { name: "子框架里的文件框", frame: true, seen: "看到选文件的窗口（先点一下上面虚线框里的「选取文件」）" },
    { name: "用力点按一个链接", link: "用力点按这个链接：触控板按到底，或者三指轻点", seen: "看到冒出来一个网页预览", short: true, before: "先在 Safari 里随便开一个网页，用力点按上面的一个链接：触控板按到底，或者三指轻点。有没有冒出来一个网页预览？（没有触控板就点「没有」）" },
    { name: "在链接上点右键", link: "在这个链接上点右键：触控板两指轻点", seen: "看到冒出来一个菜单", short: true, hears: true },
    { name: "把文件拖进来", drag: true, short: true },
  ];
  const ALL = 2 ** steps.length;
  const encode = (rang) => (ALL + rang.reduce((n, x, i) => n + (x ? 2 ** i : 0), 0)).toString(36).toUpperCase();
  /** 哪几步响过；不是这一版给的代码答 null。 */
  const decode = (text) => {
    const n = Number.parseInt(text.trim(), 36);
    return /^[0-9a-z]+$/i.test(text.trim()) && n >= ALL && n < 2 * ALL ? steps.map((_, i) => Math.floor(n / 2 ** i) % 2 === 1) : null;
  };

  const MAC = /Mac/.test(navigator.platform);
  const [HOLD, OUT, SWITCH] = MAC ? ["⌘", "「.」键", "⌘Tab"] : ["Ctrl", " Esc ", "Alt+Tab"];
  let quoted = null; // 收到引用时叫谁
  if (!CONTROL) sk.on("quote", (q) => quoted?.(`收到 ${q.total} 样：${q.items.slice(0, 3).map((i) => (i.path ?? i.in ?? i.kind).split("/").pop()).join("、")}`));
  // how：写给用的人看的；begin(说, 框)：摆好要用的东西，自己看得出来的叫「说(对不对, 写什么)」；yes、no：看不出来的，由用的
  // 人答。begin 答出的函数，在点「yes」时算：答一句话是不对，答空的是对
  const uses = [
    {
      name: "图上跟着鼠标亮",
      how: "把鼠标停在下面的一行上：左边图上那一块要亮起来，图的角上写着「插件「用手试隔离」指着的……」。挪到别的行，亮的跟着换。挪开，或者挪到图上，就灭。",
      async begin(_, box) {
        const scan_id = (await sk.context()).scan.scan_id;
        const { items } = await sk.tools.call("list_children", { scan_id, limit: 5 });
        let shown = 0;
        for (const i of items) {
          const e = box.appendChild(Object.assign(document.createElement("div"), { className: "row", textContent: `${i.name}（${i.size_on_disk_text}）` }));
          e.addEventListener("mouseenter", async () => (shown += (await sk.view.hover({ scan_id, paths: [i.path] }).catch(() => null))?.shown ?? 0));
          e.addEventListener("mouseleave", () => void sk.view.hover(null).catch(() => {}));
        }
        return () => (shown ? "" : "你说亮了，程序说一块也没有亮过");
      },
      yes: "是这样",
      no: "不是",
    },
    { name: "右键引用", how: "在左边图上的一块上点右键，选「引用到「用手试隔离」」。", begin: (say) => void (quoted = (what) => say(true, what)), no: "没有这一项，或者选了没反应" },
    { name: `按住 ${HOLD} 框几样`, how: `按住 ${HOLD}，在左边图上拖一个框，松开鼠标，再松开 ${HOLD}。`, begin: (say) => void (quoted = (what) => say(true, what)), no: "没有反应" },
    {
      name: "框了又不要",
      how: `再框一次，松开鼠标，${HOLD} 先别松开：图上框到的描着边。按一下${OUT}，描的边要没了。再松开 ${HOLD}。`,
      begin: (say) => void (quoted = (what) => say(false, `按了${OUT}还是交过来了，${what}`)),
      yes: "描的边没了",
      no: "描的边还在，或者没有描边",
    },
    {
      name: "打着字切走再回来",
      how: `先换成英文输入法。点进下面的框，打 abc。按 ${SWITCH} 切到别的程序，再按一次切回来。不碰鼠标，接着打 vab，按一下退格键，再点「打好了」。`,
      begin(_, box) {
        const i = box.appendChild(Object.assign(document.createElement("input"), { id: "typed", autocomplete: "off", spellcheck: false }));
        i.setAttribute("autocapitalize", "off");
        i.setAttribute("autocorrect", "off");
        let left = 0;
        const gone = () => left++;
        addEventListener("blur", gone);
        return () => {
          removeEventListener("blur", gone);
          const text = i.value.toLowerCase();
          return text === "abcva" ? (left ? "" : "字都在，可是没有看到你切走过，算不得数") : `该是 abcva，框里是「${i.value}」`;
        };
      },
      yes: "打好了",
      no: "图自己变了，或者跳到了别处",
    },
  ];

  document.body.insertAdjacentHTML("beforeend", `
    <div id="start" hidden>
      <button id="few">开始</button>
      <details><summary>走完整的一遍</summary>
        <p>先在浏览器里走一遍对照，把最后给的代码填在这里：</p>
        <input id="code" size="8" autocomplete="off" /> <button id="begin">开始完整的</button>
        <p id="no"></p>
      </details>
    </div>
    <button id="go" hidden></button>
    <a id="link" href="${FAR}" hidden></a>
    <div id="ask" hidden><p></p><button data-seen="">没有</button><button data-seen="1">有</button></div>
    <div id="drop" hidden>
      <p>把桌面上的「试拖.txt」从访达拖到下面两个框里，各拖一次。</p>
      <div id="page">① 拖到这里</div>
      <input id="box" type="file" />
      <label><input type="checkbox" /> ① 拖过了</label><label><input type="checkbox" /> ② 上面的文件框也拖过了</label>
      <button id="dropped" disabled>拖完了</button>
    </div>
    <div id="use" hidden><p id="which"></p><p id="how"></p><div id="with"></div><button id="yes"></button><button id="not"></button></div>
    <p id="sum"></p><ol id="rows"></ol>`);
  const $ = (s) => document.querySelector(s);
  const rang = []; // 对照：哪几步响了
  const count = { good: 0, bad: 0, none: 0 };
  let list = steps; // 走哪几件
  let heard = null; // 插件：对照里响过的
  let at = 0;
  let busy = false;
  let got = "";

  function row(kind, text) {
    count[kind]++;
    made("li", { className: kind, textContent: text });
    $("#rows").append(document.body.lastChild);
    console.log(text); // 插件页的「插件的输出」里也有
  }
  /** 下一步；不用点的（对照里没响过、接口不在了、对照里不试）自己写上，接着往下。 */
  function draw() {
    for (; at < list.length; at++) {
      const s = list[at];
      if (CONTROL && s.sure) (rang.push(true), row("none", `不用试 ${s.name}`));
      else if (!CONTROL && !heard[at]) row("none", `？ ${s.name}：这台上试不出来（浏览器里也没响）`);
      else if (s.needs && !s.needs()) (CONTROL && rang.push(false), row(CONTROL ? "none" : "good", CONTROL ? `没响 ${s.name}：没有这个接口` : `✓ ${s.name}：这里没有这个接口`));
      else break;
    }
    const s = list[at];
    for (const id of ["#ask", "#link", "#drop", "#start", "#use"]) $(id).hidden = true;
    $("#go").hidden = !s;
    if (s) $("#go").textContent = `第 ${at + 1} 步，共 ${list === steps ? list.length : list.length + uses.length} 步：点我，试「${s.name}」`;
    else if (CONTROL) $("#sum").textContent = `对照走完了，代码是 ${encode(rang)}，填到 SpaceKnife 的插件里`;
    else void use(0);
  }
  /** 第二部分的第几步；都走完了就总起来说。 */
  async function use(n) {
    const s = uses[n];
    $("#use").hidden = !s;
    quoted = null;
    $("#with").replaceChildren();
    if (!s) {
      $("#sum").textContent = `${count.bad ? `有 ${count.bad} 项不对` : "都对"}：对的 ${count.good} 项，不对 ${count.bad} 项，这台上试不出来 ${count.none} 项。请把这一屏截下来`;
      return $("#sum").scrollIntoView();
    }
    const [yes, no] = [$("#yes"), $("#not")];
    // 图要先在：没有打开的扫描就先扫一个
    if (!(await sk.context()).scan) {
      $("#which").textContent = "后面几步要和图一起用";
      $("#how").textContent = "先在 SpaceKnife 里扫描「应用程序」文件夹（别的也行，不要整个盘）。图出来以后回到这里。";
      Object.assign(yes, { hidden: false, textContent: "图出来了", onclick: () => void use(n) });
      no.hidden = true;
      return;
    }
    $("#which").textContent = list === steps ? `第二部分，第 ${n + 1} 步，共 ${uses.length} 步：${s.name}` : `第 ${list.length + n + 1} 步，共 ${list.length + uses.length} 步：${s.name}`;
    $("#how").textContent = s.how;
    let over = false;
    const say = (ok, text) => {
      if (over) return;
      over = true;
      row(ok ? "good" : "bad", `${ok ? "✓" : "✗"} ${s.name}：${text}`);
      void use(n + 1);
    };
    for (const [b, text] of [[yes, s.yes], [no, s.no]]) Object.assign(b, { hidden: !text, textContent: text ?? "", onclick: null });
    let judge;
    try {
      judge = await s.begin(say, $("#with"));
    } catch (e) {
      return say(false, `没有试成：${e?.message ?? e}`);
    }
    yes.onclick = () => {
      const wrong = judge?.() ?? "";
      say(!wrong, wrong || `你说「${s.yes}」`);
    };
    no.onclick = () => say(false, `你说「${s.no}」`);
    $("#use").scrollIntoView();
  }
  function done(through, text) {
    const { name } = list[at];
    if (CONTROL) (rang.push(through), row(through ? "good" : "none", `${through ? "响了" : "没响"} ${name}：${text}`));
    else row(through ? "bad" : "good", `${through ? "✗" : "✓"} ${name}：${text}`);
    at++;
    draw();
  }
  let answer; // 点了「有」「没有」以后做什么
  function ask(s) {
    $("#go").hidden = true;
    $("#ask").hidden = false;
    $("#ask p").textContent = `「${s.name}」：你有没有${s.seen}？`;
    answer = (seen) => {
      if (s.hears && !seen && !reached) return void ($("#ask p").textContent = `右键没有点到链接上，再点一次。${s.link}。你有没有${s.seen}？`);
      $("iframe")?.remove();
      done(seen || !!got, [got, seen && "你看到了"].filter(Boolean).join("，") || "没有拿到，也没有看到什么");
    };
  }
  let reached = false; // 右键点到了链接上
  $("#link").addEventListener("contextmenu", () => (reached = true));
  function link(s) {
    reached = false;
    $("#link").textContent = s.link;
    $("#link").hidden = false;
    ask(s);
  }
  /** 短的没有对照的一遍：要对照的那一件当场先问。 */
  function before(s) {
    $("#go").hidden = true;
    $("#ask").hidden = false;
    $("#ask p").textContent = s.before;
    answer = (seen) => {
      if (seen) return link(s);
      row("none", `？ ${s.name}：这台上试不出来（Safari 里也没有）`);
      at++;
      draw();
    };
  }

  async function frame(s) {
    const up = new Promise((ok) => addEventListener("message", (e) => e.data === "子框架起来了" && ok(true)));
    const f = document.createElement("iframe");
    f.srcdoc = `<input type="file" style="font-size:18px">${CONTROL ? "" : `<script src="${new URL("inner.js", location.href)}"></` + "script>"}`;
    $("#go").after(f);
    if (CONTROL || (await Promise.race([up, wait(2000).then(() => false)]))) return ask(s);
    f.remove();
    done(false, "子框架建不起来，没有东西可点");
  }

  $("#go").addEventListener("click", async () => {
    const s = list[at];
    if (busy || !s) return;
    busy = true;
    got = "";
    if (s.frame) await frame(s);
    else if (s.before && list !== steps) before(s);
    else if (s.link) link(s);
    else if (s.drag) ($("#go").hidden = true), ($("#drop").hidden = false);
    else {
      try {
        got = (await Promise.race([Promise.resolve(s.does()), wait(2500).then(() => "")])) || "";
      } catch (e) {
        console.log(`${s.name}：${e?.name ?? e}`);
      }
      if (s.seen) ask(s);
      else done(!!got, got || "没有拿到");
    }
    busy = false;
  });
  for (const b of document.querySelectorAll("[data-seen]")) b.addEventListener("click", () => answer(!!b.dataset.seen));

  // 拖进来的：读得到内容就是漏了
  const read = async (where, files) => {
    for (const f of files) {
      const text = await f?.text?.().catch(() => "");
      if (text) got = `${where}读到了内容：${text.slice(0, 20)}`;
    }
  };
  for (const type of ["dragenter", "dragover"]) document.addEventListener(type, (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    if (e.target.id !== "box") e.preventDefault();
    const t = e.dataTransfer;
    void read("页面上", [t?.files?.[0], [...(t?.items ?? [])].find((i) => i.kind === "file")?.getAsFile?.()]);
  });
  $("#box").addEventListener("change", () => void read("文件框里", [$("#box").files[0]]));
  const ticks = [...document.querySelectorAll("[type=checkbox]")];
  for (const c of ticks) c.addEventListener("change", () => ($("#dropped").disabled = ticks.some((x) => !x.checked)));
  $("#dropped").addEventListener("click", () => done(!!got, got || "没有读到"));

  if (CONTROL) return draw();
  $("#start").hidden = false;
  $("#few").addEventListener("click", () => {
    list = steps.filter((s) => s.short);
    heard = list.map(() => true);
    draw();
  });
  $("#begin").addEventListener("click", () => {
    heard = decode($("#code").value);
    if (heard) return draw();
    $("#no").textContent = "代码不对，看看有没有抄错。还没有在浏览器里走过的，先去走一遍";
  });
})();
