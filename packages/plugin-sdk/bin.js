#!/usr/bin/env node
// sk-plugin check | pack | release: what is done with a build (dist/).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "smol-toml";
import { runCli } from "./cli.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { allow: { type: "string", multiple: true, default: [] } } });
const [what, dist = "dist"] = positionals;
// a path or name of this computer that is meant to be there: `plugin check` stops at any other
const allow = values.allow.flatMap((text) => ["--allow", text]);
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

/** What SpaceKnife leaves out of a plugin (sk-core's package.rs), so that `plugin check` doesn't look at it. */
const LITTER = [".git*", ".DS_Store", "Thumbs.db", "desktop.ini"].flatMap((name) => [name, `${name}/**`]).map((name) => `:(exclude,icase,glob)**/${name}`);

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
    execFileSync("git", ["add", "-A", "-f", "--", ".", ...LITTER], { cwd: resolve(dist), env: { ...process.env, ...env } });
    const commit = git(["commit-tree", git(["write-tree"], env), "-p", "HEAD", "-m", `${tag}, built`]);
    git(["tag", "-a", "-m", tag, tag, commit]);
  } finally {
    rmSync(index, { force: true });
  }
  console.log(`${tag} is made. To publish it:\n\n  git push origin HEAD ${tag}\n`);
}

if (!["check", "pack", "release"].includes(what)) stop("sk-plugin check | pack | release [dist] [--allow TEXT]...");
if (!existsSync(resolve(dist, "plugin.toml"))) stop(`There is no build in ${dist}: npm run build`);
try {
  const status = runCli(["plugin", what === "pack" ? "pack" : "check", dist, ...allow]);
  if (status) process.exit(status);
  if (what === "release") release();
} catch (e) {
  stop(e.message);
}
