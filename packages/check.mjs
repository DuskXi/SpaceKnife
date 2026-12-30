// The way of somebody who begins a plugin, for each template: `plugin new`, npm install, the tests, the
// types, the build, SpaceKnife's own check and the .skplugin, all of it in the home folder of a user whose
// name must not get into what is built. Before that, the tests of plugin-sdk. After it, the examples
// (examples/plugins): where they are, and taken out into a plugin of one's own as their READMEs say.
//   node packages/check.mjs path/to/spaceknife-cli [folder to work in]
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const cli = resolve(process.argv[2] ?? "");
const work = mkdtempSync(join(process.argv[3] ?? tmpdir(), "sk-plugins-"));
const env = { ...process.env, SPACEKNIFE_HOME: join(work, "home"), SPACEKNIFE_LANGUAGE: "en" };
const run = (cwd, command, more) => {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, env: { ...env, ...more }, stdio: "inherit" });
};
const home = join(work, "home", "mary");
const mary = { HOME: home, USERPROFILE: home, USERNAME: "mary", USER: "mary" };
/** Looked for here as well: what is to find it could be what is broken. */
const clean = (dist) => {
  const files = readdirSync(dist, { recursive: true }).map((f) => join(dist, f)).filter((f) => statSync(f).isFile());
  const told = files.filter((f) => /\bmary\b/i.test(readFileSync(f, "utf8")));
  if (told.length) throw new Error(`the author's name is in ${told.join(", ")}`);
};
/** What the tag of a release has: the build, and nothing that the check has not looked at. */
const released = (folder) => {
  const git = (...args) => execFileSync("git", ["-c", "user.name=mary", "-c", "user.email=mary@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" });
  run(folder, "npm run build");
  const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(join(folder, "dist"), join(f.parentPath, f.name)).replaceAll("\\", "/")).sort();
  const built = files(join(folder, "dist"));
  for (const f of [".DS_Store", ".gitattributes", "assets/Thumbs.db"]) writeFileSync(join(folder, "dist", f), home);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "the source");
  const who = { GIT_AUTHOR_NAME: "mary", GIT_AUTHOR_EMAIL: "mary@example.com", GIT_COMMITTER_NAME: "mary", GIT_COMMITTER_EMAIL: "mary@example.com", GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "tag.gpgsign", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "commit.gpgsign", GIT_CONFIG_VALUE_1: "false" };
  run(folder, "npx sk-plugin release", { ...mary, ...who });
  const there = git("ls-tree", "-r", "--name-only", "v0.1.0").trim().split("\n").sort();
  if (String(there) !== String(built)) throw new Error(`the tag has ${there}, and the build ${built}`);
};
const install = "npm install --no-audit --no-fund --no-package-lock";

try {
  const sdk = join(import.meta.dirname, "plugin-sdk");
  run(sdk, install);
  run(sdk, "npm test");
  mkdirSync(env.SPACEKNIFE_HOME);
  mkdirSync(home, { recursive: true });
  for (const template of ["vue", "react", "vanilla-ts"]) {
    const folder = join(home, template);
    run(home, `"${cli}" plugin new ${template} --template ${template}`);
    run(folder, install);
    run(folder, "npm test");
    run(folder, "npm run pack", mary);
    clean(join(folder, "dist"));
    if (!readdirSync(folder).includes(`me.${template}-0.1.0.skplugin`)) throw new Error(`${template}: there is no .skplugin`);
    // while developing, frameworks and source maps write whole paths
    run(folder, "npx vite build --mode development --sourcemap", { NODE_ENV: "development" });
    clean(join(folder, "dist"));
    run(folder, "npx sk-plugin check", mary);
    // one that gets in all the same stops it, until the author says that it is meant to be there
    const assets = join(folder, "dist", "assets");
    const script = readdirSync(assets).find((f) => f.endsWith(".js"));
    appendFileSync(join(assets, script), `\n// ${home}`);
    for (const what of ["check", "pack", "release"]) {
      const { status, stderr } = spawnSync(process.execPath, ["sdk/bin.js", what], { cwd: folder, env: { ...env, ...mary }, encoding: "utf8" });
      if (!status || !stderr.includes(`assets/${script}:`)) throw new Error(`${template}: ${what} went on with a path of the author's in it: ${stderr}`);
    }
    run(folder, `npx sk-plugin check --allow "${home}"`, mary);
    if (template === "vue") released(folder);
  }
  const examples = join(import.meta.dirname, "..", "examples", "plugins");
  for (const name of readdirSync(examples)) {
    const example = join(examples, name);
    run(example, install);
    run(example, "npm test");
    run(example, "npm run pack", { SPACEKNIFE_CLI: cli });
    const mine = join(home, `my-${name}`);
    run(home, `"${cli}" plugin new my-${name} --template vanilla-ts`);
    for (const what of ["src", "tests"]) rmSync(join(mine, what), { recursive: true });
    for (const what of ["src", "tests", "index.html", "icon.svg", "plugin.toml"]) cpSync(join(example, what), join(mine, what), { recursive: true });
    run(mine, install);
    run(mine, "npm test");
    run(mine, "npm run pack", mary);
    clean(join(mine, "dist"));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
