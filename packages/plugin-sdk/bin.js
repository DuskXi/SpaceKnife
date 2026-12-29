#!/usr/bin/env node
// sk-plugin check | pack | release: what is done with a build (dist/).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { runCli } from "./cli.js";

const [what, dist = "dist"] = process.argv.slice(2);
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

/** Where the build names the home folder of this computer's user, whichever way the path is written: who
 *  installs the plugin would read their name there. */
function homeIn(folder) {
  const parts = homedir().replace(/^[a-z]:/i, "").split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return []; // (`/root` says nothing of anybody)
  const home = new RegExp(`[\\\\/]${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]+")}(?![\\p{L}\\p{N}_-])`, "iu");
  return readdirSync(folder, { recursive: true })
    .filter((f) => statSync(join(folder, f)).isFile())
    .flatMap((f) => {
      const line = readFileSync(join(folder, f), "utf8").split("\n").findIndex((l) => home.test(l));
      return line < 0 ? [] : [`${f}:${line + 1}`];
    });
}

/** The build as a commit of its own, a child of the one it was made of, with the tag. The branch isn't
 *  touched, and the source has no built files in it; SpaceKnife installs from the tag. */
function release() {
  const git = (args, env) => execFileSync("git", args, { encoding: "utf8", env: { ...process.env, ...env } }).trim();
  if (git(["status", "--porcelain"])) stop("There are changes that are not committed: the tag would not say what it was made of.");
  const tag = `v${parse(readFileSync(resolve(dist, "plugin.toml"), "utf8")).version}`;
  if (git(["tag", "--list", tag])) stop(`${tag} is there already: a new version needs a new number in plugin.toml.`);
  const index = resolve(git(["rev-parse", "--git-dir"]), "sk-release-index");
  const env = { GIT_INDEX_FILE: index, GIT_WORK_TREE: resolve(dist), GIT_DIR: resolve(git(["rev-parse", "--git-dir"])) };
  try {
    rmSync(index, { force: true });
    execFileSync("git", ["add", "-A", "-f", "."], { cwd: resolve(dist), env: { ...process.env, ...env } });
    const commit = git(["commit-tree", git(["write-tree"], env), "-p", "HEAD", "-m", `${tag}, built`]);
    git(["tag", "-a", "-m", tag, tag, commit]);
  } finally {
    rmSync(index, { force: true });
  }
  console.log(`${tag} is made. To publish it:\n\n  git push origin HEAD ${tag}\n`);
}

if (!["check", "pack", "release"].includes(what)) stop("sk-plugin check | pack | release [dist]");
if (!existsSync(resolve(dist, "plugin.toml"))) stop(`There is no build in ${dist}: npm run build`);
const told = homeIn(resolve(dist));
if (told.length) stop(`The path of your home folder is in the build, and everybody who installs the plugin could read your name there:\n  ${told.join("\n  ")}\nTake it out, build again and then ${what}.`);
try {
  const status = runCli(what === "pack" ? ["plugin", "pack", dist] : ["plugin", "check", dist]);
  if (status) process.exit(status);
  if (what === "release") release();
} catch (e) {
  stop(e.message);
}
