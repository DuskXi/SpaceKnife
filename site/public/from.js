// Which site sent the visitor. Found out on the page they enter by, handed from page to page in the
// links they click (?from=), and in the end given to the download (Landing.astro), so that the
// download counts tell which places send people (docs/packaging.md, section 9). Nothing is stored in
// the browser, and nothing is sent by this script.
(() => {
  /** The apps whose built-in browser says so, and seldom where the link was. */
  const APPS = [
    [/MicroMessenger/i, "weixin.qq.com"],
    [/__weibo__/i, "weibo.com"],
    [/xhsdiscover|xiaohongshu/i, "xiaohongshu.com"],
    [/aweme/i, "douyin.com"],
    [/BiliApp/i, "bilibili.com"],
    [/ZhihuHybrid|com\.zhihu/i, "zhihu.com"],
    [/\bQQ\/\d/, "qq.com"],
    [/FBAN|FBAV/, "facebook.com"],
    [/Twitter for|TwitterAndroid/, "x.com"],
    [/\bReddit\//, "reddit.com"],
  ];
  // 1. the address: a link of ours (?from=xhs), or what other sites add themselves
  const asked = new URLSearchParams(location.search);
  let from = asked.get("from") || asked.get("utm_source") || asked.get("ref") || "";
  // 2. the page with the link: what the browser sends as the Referer header, of another site its
  // host name; an app may give its own (android-app://com.reddit.frontpage)
  if (!from && document.referrer) {
    try {
      const host = new URL(document.referrer).hostname;
      if (host !== location.hostname) from = host;
    } catch {
      /* a referrer that is no address */
    }
  }
  // 3. the app this page is open in
  if (!from) from = APPS.find(([is]) => is.test(navigator.userAgent))?.[1] ?? "";
  from = from.toLowerCase().replace(/^www\./, "");
  if (!/^[0-9a-z](?:[0-9a-z.-]{0,58}[0-9a-z])?$/.test(from)) return;
  document.documentElement.dataset.from = from;
  // out of the address bar again: whoever copies the address passes it on without this visit's source
  if (asked.has("from")) {
    asked.delete("from");
    const rest = asked.toString();
    history.replaceState(history.state, "", location.pathname + (rest ? `?${rest}` : "") + location.hash);
  }
  // to the next page of this website, also into a new tab
  const along = (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!a || a.origin !== location.origin || a.pathname === location.pathname) return;
    const plain = a.href;
    const to = new URL(plain);
    to.searchParams.set("from", from);
    a.href = to.href;
    setTimeout(() => (a.href = plain)); // the link as it was, for "copy link" later on
  };
  document.addEventListener("click", along);
  document.addEventListener("auxclick", along);
  // the guide's language menu is no link: it changes the path and keeps the rest of the address
  const menu = (e) => {
    if (e.target instanceof Element && e.target.closest("starlight-lang-select")) history.replaceState(history.state, "", `?from=${from}${location.hash}`);
  };
  document.addEventListener("change", menu, true);
})();
