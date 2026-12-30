// The files behind the download links (docs/packaging.md, section 9): those of SpaceKnife's
// releases, and later the plugin catalog, fetched from GitHub and passed on through Cloudflare's
// network, for places where GitHub's file host is slow. Nothing else is fetched: this is no open
// proxy.
//
//   /v0.3.7/<file>    the release's file
//   /plugins/<path>   the file on the repository's `plugin-catalog` branch
//
// Cloudflare's cache stands in front of it (wrangler.jsonc) and answers most requests, ranges
// included: it asks for whole files, without the Range header. A range that does get here (a
// continued download the cache doesn't take part in) is GitHub's to answer.

const REPO = "DuskXi/SpaceKnife";
const SITE = "https://spaceknife.kaltsit.dev/";

/** A release's files and a plugin's packages carry their version and never change. */
const FOR_GOOD = "public, max-age=31536000, immutable";
const FOR_A_WHILE = "public, max-age=300";
const NOT_KEPT = "no-store";

// no part starts with a dot, and an escape (%2e, %2f) is no part: the path can't leave its folder
const RELEASE = /^\/(v\d+\.\d+\.\d+)\/([0-9A-Za-z_][0-9A-Za-z._-]{0,199})$/;
const PLUGIN = /^\/plugins\/((?:[0-9A-Za-z_][0-9A-Za-z._-]{0,99}\/){0,3}[0-9A-Za-z_][0-9A-Za-z._-]{0,99})$/;

/** What a path stands for: where GitHub has it, and how long the answer may be kept. */
export function target(path) {
  const file = RELEASE.exec(path);
  if (file) return { url: `https://github.com/${REPO}/releases/download/${file[1]}/${file[2]}`, keep: FOR_GOOD, tag: file[1], file: file[2] };
  const plugin = PLUGIN.exec(path);
  if (plugin)
    return {
      url: `https://raw.githubusercontent.com/${REPO}/plugin-catalog/${plugin[1]}`,
      keep: plugin[1].endsWith(".skplugin") ? FOR_GOOD : FOR_A_WHILE,
    };
  return null;
}

/** GitHub's answer; a release's file comes with one redirect to where GitHub keeps files. */
async function fromGitHub(url, request) {
  const headers = { "User-Agent": "SpaceKnife-download" };
  for (const name of ["Range", "If-Range"]) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  const ask = { method: request.method, redirect: "manual", headers };
  const first = await fetch(url, ask);
  if (first.status < 300 || first.status > 399) return first;
  const next = URL.parse(first.headers.get("Location") ?? "", url);
  if (next?.protocol !== "https:" || !next.hostname.endsWith(".githubusercontent.com")) return null;
  return fetch(next, ask);
}

const PASSED_ON = ["Content-Type", "Content-Length", "Content-Range", "Content-Disposition", "ETag", "Last-Modified"];

export function answer(body, status, keep, more = {}) {
  return new Response(body, {
    status,
    headers: {
      ...more,
      "Cache-Control": keep,
      // the website asks whether a file can be had before it sends the visitor here
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** The file a request asks for. `fetched(tag, file)`: a release's whole file came from GitHub, which
 * has counted that as a download. */
export async function serve(request, fetched = () => {}) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return answer("Method not allowed\n", 405, NOT_KEPT, { Allow: "GET, HEAD" });
  const { pathname } = new URL(request.url);
  if (pathname === "/") return answer(null, 302, NOT_KEPT, { Location: SITE });
  const t = target(pathname);
  if (!t) return answer("Not found\n", 404, NOT_KEPT);
  let res = null;
  try {
    res = await fromGitHub(t.url, request);
  } catch {
    // no answer: below
  }
  // not kept: a release's files are asked for right when it comes out
  if (res?.status === 404) return answer("Not found\n", 404, NOT_KEPT);
  // whatever else goes wrong between here and GitHub, the visitor may still get there
  if (res?.status !== 200 && res?.status !== 206) return answer(null, 302, NOT_KEPT, { Location: t.url });
  if (request.method === "GET" && t.tag) fetched(t.tag, t.file);
  const headers = { "Accept-Ranges": "bytes" };
  for (const name of PASSED_ON) {
    const value = res.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return answer(res.body, res.status, t.keep, headers);
}
