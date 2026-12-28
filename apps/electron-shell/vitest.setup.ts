// Once before the test files, which run at the same time in processes of their own.

import { createRequire } from "node:module";

/** An Electron package installed without its program (CI: ELECTRON_SKIP_BINARY_DOWNLOAD) downloads
 *  it when it is first asked for. Asked for here, two test files can't both unpack it into the same
 *  folder. Without a network the tests that need it fail with their own message. */
export default function setup(): void {
  try {
    createRequire(import.meta.url)("electron");
  } catch (e) {
    console.warn(String(e));
  }
}
