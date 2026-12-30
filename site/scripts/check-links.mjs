// Every link from one page of the built website to another leads somewhere: the page is there, and so is
// the heading it names. Links to other sites are not looked at. Run after `pnpm build`:
//   node scripts/check-links.mjs [dist]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HOST = "https://spaceknife.kaltsit.dev"; // astro.config.mjs, `site`
const dist = process.argv[2] ?? "dist";

const files = readdirSync(dist, { recursive: true }).map((f) => String(f).replaceAll("\\", "/"));
/** By address: `/docs/`, `/404.html`. */
const pages = new Map(files.filter((f) => f.endsWith(".html")).map((f) => [`/${f.replace(/(^|\/)index\.html$/, "$1")}`, readFileSync(join(dist, f), "utf8")]));
const names = new Map([...pages].map(([at, html]) => [at, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
if (!pages.has("/")) throw new Error(`${dist}: no website here (pnpm build)`);

let links = 0;
const bad = new Set();
for (const [at, html] of pages) {
  for (const [, href] of html.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
    const to = new URL(href.replaceAll("&amp;", "&"), HOST + at);
    if (to.origin !== HOST) continue;
    links++;
    const [path, name] = [decodeURIComponent(to.pathname), decodeURIComponent(to.hash.slice(1))];
    const page = [path, `${path}/`].find((p) => pages.has(p));
    if (page === undefined) {
      if (path.endsWith("/") || !existsSync(join(dist, path))) bad.add(`${at}: ${href} (no such page)`);
    } else if (name && !names.get(page).has(name)) bad.add(`${at}: ${href} (nothing there has this name)`);
  }
}
for (const b of bad) console.error(b);
console.log(`${pages.size} pages, ${links} links between them, ${bad.size} of them lead nowhere`);
process.exitCode = bad.size ? 1 : 0;
