// Counting downloads. GitHub counts what it hands out itself; a file from Cloudflare's cache never
// gets there. So two things are counted here: `served`, the downloads visitors started, by file, day
// and the site they came from; and `fetched`, how often the Worker took a file from GitHub, which
// GitHub has counted too. A file's downloads altogether: GitHub's count - fetched + served.
//
// No address, no browser, no cookie is looked at or kept: a row is a day, a file, a site and a number.

import { target } from "./files.js";

/** A site as it is counted: a host name or a short word (`xhs`), "" for anything else. Kept as it
 * came: which names are the same place is for whoever shows the counts to say. */
export function source(text) {
  const s = (text ?? "").toLowerCase().replace(/^www\./, "");
  return /^[0-9a-z](?:[0-9a-z.-]{0,58}[0-9a-z])?$/.test(s) ? s : "";
}

/** Where a request came from: what the website's page says, else the page with the link, as the
 * browser tells it (`Referer`): somebody linked to the file itself. The website's own name there
 * means that the page didn't know either. */
export function cameFrom(request) {
  const said = source(new URL(request.url).searchParams.get("from"));
  if (said) return said;
  return source(URL.parse(request.headers.get("Referer") ?? "")?.hostname);
}

/** The release's file a request starts to download; null: it doesn't. A download in several pieces
 * counts once, for the piece at the start; asking whether a file is there doesn't count. */
export function started(request) {
  if (request.method !== "GET") return null;
  const range = request.headers.get("Range");
  if (range !== null && !/^bytes=0-/.test(range)) return null;
  // ourselves: the Download check workflow, and the tests that take 0.3.4's files (packaging/release-034.mjs)
  if (request.headers.get("User-Agent")?.startsWith("SpaceKnife-check")) return null;
  const t = target(new URL(request.url).pathname);
  return t?.tag ? { tag: t.tag, file: t.file } : null;
}

/** Sites told apart per day; what comes on top is one. Keeps made-up names from filling the table. */
const SITES = 200;
const DAYS = 90;

/** The two counts in a Durable Object's database (`ctx.storage.sql`). */
export class Counts {
  constructor(sql, today = () => new Date().toISOString().slice(0, 10)) {
    this.sql = sql;
    this.today = today;
    sql.exec("CREATE TABLE IF NOT EXISTS served (day TEXT, tag TEXT, file TEXT, source TEXT, n INTEGER, PRIMARY KEY (day, tag, file, source)) WITHOUT ROWID");
    sql.exec("CREATE TABLE IF NOT EXISTS fetched (day TEXT, tag TEXT, file TEXT, n INTEGER, PRIMARY KEY (day, tag, file)) WITHOUT ROWID");
  }

  serve(tag, file, from) {
    const day = this.today();
    let site = source(from);
    if (site) {
      const [{ known, all }] = this.sql
        .exec("SELECT COUNT(DISTINCT CASE WHEN source = ? THEN 1 END) AS known, COUNT(DISTINCT source) AS \"all\" FROM served WHERE day = ?", site, day)
        .toArray();
      if (!known && all >= SITES) site = "other";
    }
    this.sql.exec("INSERT INTO served VALUES (?, ?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1", day, tag, file, site);
  }

  fetch(tag, file) {
    this.sql.exec("INSERT INTO fetched VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1", this.today(), tag, file);
  }

  /** Each file's two counts since the beginning, and the last weeks by day and site. */
  report() {
    const all = (q, ...args) => this.sql.exec(q, ...args).toArray();
    const since = new Date(Date.parse(this.today()) - DAYS * 86_400_000).toISOString().slice(0, 10);
    return {
      files: all(
        `SELECT tag, file, SUM(s) AS served, SUM(f) AS fetched FROM (
           SELECT tag, file, n AS s, 0 AS f FROM served UNION ALL SELECT tag, file, 0, n FROM fetched
         ) GROUP BY tag, file ORDER BY tag, file`,
      ),
      days: all("SELECT day, source, SUM(n) AS served FROM served WHERE day > ? GROUP BY day, source ORDER BY day, source", since),
    };
  }
}
