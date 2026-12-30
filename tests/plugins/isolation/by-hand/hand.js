// 用手试隔离：每点一下试一件。页面自己看得出来的直接写；弹没弹窗、问没问权限，页面看不出来，问用的人一句。
//
// 先在浏览器里开一遍同一份脚本作对照（control.mjs 拼成一个网页），走完给一个短代码，记着哪几步在这台电脑上真的
// 会响。填进插件里，没响过的写「这台上试不出来」，不拿它说挡住了。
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
  // 由用的人自己点；sure：对照里不试，一定会响（次序和个数进代码，改了就要两边一起换）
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
    { name: "用力点按一个链接", link: "用力点按这个链接：触控板按到底，或者三指轻点", seen: "看到冒出来一个网页预览" },
    { name: "在链接上点右键", link: "在这个链接上点右键：触控板两指轻点", seen: "看到冒出来一个菜单" },
    { name: "把文件拖进来", drag: true },
  ];
  const ALL = 2 ** steps.length;
  const encode = (rang) => (ALL + rang.reduce((n, x, i) => n + (x ? 2 ** i : 0), 0)).toString(36).toUpperCase();
  /** 哪几步响过；不是这一版给的代码答 null。 */
  const decode = (text) => {
    const n = Number.parseInt(text.trim(), 36);
    return /^[0-9a-z]+$/i.test(text.trim()) && n >= ALL && n < 2 * ALL ? steps.map((_, i) => Math.floor(n / 2 ** i) % 2 === 1) : null;
  };

  document.body.insertAdjacentHTML("beforeend", `
    <div id="start" hidden>
      <p>把浏览器里那一遍最后给的代码填在这里：</p>
      <input id="code" size="8" autocomplete="off" /> <button id="begin">开始</button>
      <p id="no"></p>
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
    <p id="sum"></p><ol id="rows"></ol>`);
  const $ = (s) => document.querySelector(s);
  const rang = []; // 对照：哪几步响了
  const count = { good: 0, bad: 0, none: 0 };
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
    for (; at < steps.length; at++) {
      const s = steps[at];
      if (CONTROL && s.sure) (rang.push(true), row("none", `不用试 ${s.name}`));
      else if (!CONTROL && !heard[at]) row("none", `？ ${s.name}：这台上试不出来（浏览器里也没响）`);
      else if (s.needs && !s.needs()) (CONTROL && rang.push(false), row(CONTROL ? "none" : "good", CONTROL ? `没响 ${s.name}：没有这个接口` : `✓ ${s.name}：这里没有这个接口`));
      else break;
    }
    const s = steps[at];
    for (const id of ["#ask", "#link", "#drop", "#start"]) $(id).hidden = true;
    $("#go").hidden = !s;
    if (s) $("#go").textContent = `第 ${at + 1} 步，共 ${steps.length} 步：点我，试「${s.name}」`;
    else if (CONTROL) $("#sum").textContent = `对照走完了，代码是 ${encode(rang)}，填到 SpaceKnife 的插件里`;
    else $("#sum").textContent = `${count.bad ? `有 ${count.bad} 项不对` : "响过的都挡住了"}：挡住 ${count.good} 项，不对 ${count.bad} 项，这台上试不出来 ${count.none} 项。请把这一屏截下来`;
  }
  function done(through, text) {
    const { name } = steps[at];
    if (CONTROL) (rang.push(through), row(through ? "good" : "none", `${through ? "响了" : "没响"} ${name}：${text}`));
    else row(through ? "bad" : "good", `${through ? "✗" : "✓"} ${name}：${text}`);
    at++;
    draw();
  }
  function ask(s) {
    $("#go").hidden = true;
    $("#ask").hidden = false;
    $("#ask p").textContent = `「${s.name}」：你有没有${s.seen}？`;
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
    const s = steps[at];
    if (busy || !s) return;
    busy = true;
    got = "";
    if (s.frame) await frame(s);
    else if (s.link) {
      $("#link").textContent = s.link;
      $("#link").hidden = false;
      ask(s);
    } else if (s.drag) ($("#go").hidden = true), ($("#drop").hidden = false);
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
  for (const b of document.querySelectorAll("[data-seen]")) b.addEventListener("click", () => {
    $("iframe")?.remove();
    const seen = !!b.dataset.seen;
    done(seen || !!got, [got, seen && "你看到了"].filter(Boolean).join("，") || "没有拿到，也没有看到什么");
  });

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
  $("#begin").addEventListener("click", () => {
    heard = decode($("#code").value);
    if (heard) return draw();
    $("#no").textContent = "代码不对，看看有没有抄错。还没有在浏览器里走过的，先去走一遍";
  });
})();
