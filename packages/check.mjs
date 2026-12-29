// The way of somebody who begins a plugin, for each template: `plugin new`, npm install, the tests, the
// types, the build, SpaceKnife's own check and the .skplugin, all of it in the home folder of a user whose
// name must not get into what is built. Before that, the tests of plugin-sdk.
//   node packages/check.mjs path/to/spaceknife-cli [folder to work in]
import { execSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
