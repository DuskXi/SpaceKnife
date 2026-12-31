// The real 0.3.4 files that the update tests start from:
//
//   node packaging/release-034.mjs <folder> <file>...
//
// Every build tests the update from them, and taken from the release each time they were a good part
// of the downloads GitHub counts (98 of 194 on 2026-12-31). So they come through the download address
// (workers/download), whose cache has them, under the name that isn't counted there
// (workers/download/counts.js); what the Worker takes from GitHub for it is subtracted from GitHub's
// count (docs/packaging.md, section 9). From the release itself when that doesn't work. Either way
// it is the file whose SHA-256 GitHub states. Needs `gh` and GH_TOKEN.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const REPO = "DuskXi/SpaceKnife";
const TAG = "v0.3.4";
const BASE = "https://dl.spaceknife.kaltsit.dev";
/** counts.js leaves out whoever begins its name like this. */
export const NOT_COUNTED = "SpaceKnife-check";
const LONGEST = 5 * 60_000;

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** `files` into `folder`. `want`: the SHA-256 of each, as GitHub states it; `fromRelease(name)` puts
 *  one there from the release. Says for each where it came from. */
export async function take(folder, files, want, fromRelease, { base = BASE, say = console.log } = {}) {
  mkdirSync(folder, { recursive: true });
  for (const name of files) {
    const sha = want.get(name);
    if (!sha) throw new Error(`${TAG} has no file ${name}, or GitHub states no SHA-256 of it`);
    const at = join(folder, name);
    const there = async () => existsSync(at) && (await sha256(at)) === sha;
    if (await there()) {
      say(`${name}: there already`);
      continue;
    }
    let why;
    try {
      const headers = { "User-Agent": NOT_COUNTED };
      const r = await fetch(`${base}/${TAG}/${name}?v=${sha.slice(0, 16)}`, { headers, signal: AbortSignal.timeout(LONGEST) });
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      await pipeline(Readable.fromWeb(r.body), createWriteStream(at));
      if (!(await there())) throw new Error("it isn't the file that GitHub has");
      say(`${name}: through the download address (${r.headers.get("cf-cache-status") ?? "no cache"})`);
      continue;
    } catch (e) {
      why = e.cause?.message ?? e.message;
    }
    rmSync(at, { force: true });
    fromRelease(name);
    if (!(await there())) throw new Error(`${name} from the release isn't the file whose SHA-256 GitHub states`);
    say(`${name}: from the release, which counts it as a download (the download address: ${why})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, ...files] = process.argv.slice(2);
  if (!folder || !files.length) throw new Error("usage: node packaging/release-034.mjs <folder> <file>...");
  const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "inherit"] });
  const { assets } = JSON.parse(gh("api", `repos/${REPO}/releases/tags/${TAG}`));
  const want = new Map(assets.map((a) => [a.name, a.digest?.replace(/^sha256:/, "")]));
  await take(folder, files, want, (name) => gh("release", "download", TAG, "--repo", REPO, "--dir", folder, "--pattern", name, "--clobber"));
}
