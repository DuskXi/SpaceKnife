// The way of somebody who begins a plugin, for each template: `plugin new`, npm install, the tests, the
// types, the build, SpaceKnife's own check and the .skplugin. Before that, the tests of plugin-sdk.
//   node packages/check.mjs path/to/spaceknife-cli [folder to work in]
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve(process.argv[2] ?? "");
const work = mkdtempSync(join(process.argv[3] ?? tmpdir(), "sk-plugins-"));
const env = { ...process.env, SPACEKNIFE_HOME: join(work, "home"), SPACEKNIFE_LANGUAGE: "en" };
const run = (cwd, command) => {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, env, stdio: "inherit" });
};
const install = "npm install --no-audit --no-fund --no-package-lock";

try {
  const sdk = join(import.meta.dirname, "plugin-sdk");
  run(sdk, install);
  run(sdk, "npm test");
  mkdirSync(env.SPACEKNIFE_HOME);
  for (const template of ["vue", "react", "vanilla-ts"]) {
    const folder = join(work, template);
    run(work, `"${cli}" plugin new ${template} --template ${template}`);
    run(folder, install);
    run(folder, "npm test");
    run(folder, "npm run pack");
    if (!readdirSync(folder).includes(`me.${template}-0.1.0.skplugin`)) throw new Error(`${template}: there is no .skplugin`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
