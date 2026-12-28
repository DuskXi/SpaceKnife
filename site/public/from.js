// Which site sent the visitor. The name goes along with a download (?from=, Landing.astro), so that
// the download counts tell which places send people (docs/packaging.md, section 9). It comes from the
// address (?from=xhs, ?utm_source=…) or is the referring page's host name. Nothing is stored in the
// browser, and nothing is sent by this script.
(() => {
  const asked = new URLSearchParams(location.search);
  let from = asked.get("from") || asked.get("utm_source") || "";
  if (!from && document.referrer) {
    try {
      const host = new URL(document.referrer).hostname;
      if (host !== location.hostname) from = host;
    } catch {
      /* a referrer that is no address */
    }
  }
  from = from.toLowerCase().replace(/^www\./, "");
  if (!/^[0-9a-z](?:[0-9a-z.-]{0,58}[0-9a-z])?$/.test(from)) return;
  document.documentElement.dataset.from = from;
  // on the way from a page of the guide, or from the other language, to the downloads
  document.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!a || a.origin !== location.origin || !/^\/(?:zh\/)?$/.test(a.pathname) || a.pathname === location.pathname) return;
    const to = new URL(a.href);
    to.searchParams.set("from", from);
    a.href = to.href;
  });
})();
