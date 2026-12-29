// How a folder is made again, in the words of a terminal, and with which tools: as far as names of files
// say it. What they don't say is left out. A name of the user's own stands in a command only when it is
// plain: whoever copies it pastes it into a terminal.

import { isSame, nameOf, separator, way } from "./paths.js";

/** What a dependency list is called, for all kinds; and what keeps the exact versions. */
export const LISTS = ["package.json", "Cargo.toml", "pyproject.toml", "setup.py", "requirements*.txt", "Pipfile", "environment.yml", "go.mod", "pom.xml", "build.sbt", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "conanfile.txt", "conanfile.py", "vcpkg.json", "composer.json", "Podfile", "Package.swift", "pubspec.yaml", "build.zig", "*.csproj", "*.fsproj", "*.vbproj", "*.uproject"];
export const EXACT = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "Cargo.lock", "uv.lock", "poetry.lock", "pdm.lock", "Pipfile.lock", "go.sum", "composer.lock", "Podfile.lock", "Package.resolved", "pubspec.lock", "gradle.lockfile", "packages.lock.json"];
/** The kinds that are filled by such versions. */
export const LOCKED = ["node", "rust", "venv", "vendor", "pods", "swift", "dart-tool"];

/** By what lies in node_modules, which says what really filled it; then by the lock file. */
const NODE_IN = [[".modules.yaml", "pnpm"], [".yarn-integrity", "Yarn"], [".yarn-state.yml", "Yarn"], [".package-lock.json", "npm"]];
const NODE_LOCK = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "Yarn"], ["bun.lock", "Bun"], ["bun.lockb", "Bun"], ["package-lock.json", "npm"], ["npm-shrinkwrap.json", "npm"]];
const PYTHON = [["uv.lock", "uv", "uv sync"], ["poetry.lock", "Poetry", "poetry install"], ["pdm.lock", "PDM", "pdm install"], ["Pipfile", "Pipenv", "pipenv install"]];

const plain = (name) => /^[\w.][\w.-]*$/.test(name);
const plainWay = (text) => text.split("/").every(plain);

/** @param item a folder that was recognised; `project`: where it belongs
 *  @param has whether a folder has something by a name: `(path, name) → Promise<boolean>`
 *  @param up the folders from the project up to its repository, nearest first
 *  → { tool, by, where, commands }: `tool` was used, `by` says so; `commands` are run in `where`; none:
 *    nothing says which */
export async function redoOf(item, project, { has, up, first }) {
  const { kind, path } = item;
  const windows = separator(path) === "\\";
  const here = (tool, by, ...commands) => ({ tool, by, where: project, commands });
  /** The first of some pairs whose file lies in one of some folders. */
  const pick = async (pairs, folders) => {
    for (const where of folders) for (const pair of pairs) if (await has(where, pair[0])) return { where, pair };
    return null;
  };
  const inside = way(path, project);
  const own = path !== project && plainWay(inside) ? inside : null;
  const script = async (name, otherwise) => {
    const file = windows ? [`${name}.bat`, `${name}.cmd`] : [name];
    const at = await pick(file.map((f) => [f]), up);
    return at ? [at.where, windows ? `.\\${name}` : `./${name}`] : [project, otherwise];
  };

  switch (kind.id) {
    case "node": {
      const lock = await pick(NODE_LOCK, up);
      const filled = await pick(NODE_IN, [path]);
      const [by, tool] = (filled ?? lock)?.pair ?? [];
      return tool ? { tool, by, where: lock?.where ?? project, commands: [`${tool.toLowerCase()} install`] } : null;
    }
    case "venv": {
      const lock = await pick(PYTHON, up);
      if (lock) return { tool: lock.pair[1], by: lock.pair[0], where: lock.where, commands: [lock.pair[2]] };
      const list = (await first(project, "requirements.txt")) ?? (await first(project, "requirements*.txt"));
      if (!list || !plain(list) || !own || own.includes("/")) return null;
      return here("pip", list, `${windows ? "python" : "python3"} -m venv ${own}`, windows ? `${own}\\Scripts\\python -m pip install -r ${list}` : `${own}/bin/python -m pip install -r ${list}`);
    }
    case "rust": {
      if (!(await has(project, "Cargo.toml"))) return null;
      const release = await has(path, "release/");
      const debug = await has(path, "debug/");
      return here("cargo", "Cargo.toml", ...(debug || !release ? ["cargo build"] : []), ...(release ? ["cargo build --release"] : []));
    }
    case "jvm": {
      if (!(await has(project, "pom.xml"))) return here("sbt", "build.sbt", "sbt compile");
      const [where, mvn] = await script("mvnw", "mvn");
      return { tool: "Maven", by: "pom.xml", where, commands: [`${mvn} package`] };
    }
    case "gradle": {
      const [where, gradle] = await script("gradlew", "gradle");
      return { tool: "Gradle", by: await first(project, "build.gradle*"), where, commands: [`${gradle} build`] };
    }
    case "cmake":
      return own && (await has(project, "CMakeLists.txt")) ? here("CMake", "CMakeLists.txt", `cmake -S . -B ${own}`, `cmake --build ${own}`) : null;
    case "dotnet": {
      const by = (await first(project, "*.csproj")) ?? (await first(project, "*.fsproj")) ?? (await first(project, "*.vbproj"));
      return here("dotnet", by, (await has(path, "Release/")) ? "dotnet build -c Release" : "dotnet build");
    }
    case "vendor":
      return (await has(path, "modules.txt")) ? here("Go", "go.mod", "go mod vendor") : here("Composer", "composer.json", "composer install");
    case "tox":
      // (what says so may be another file: then its folder's name does)
      return isSame(nameOf(path), ".nox", path) ? here("nox", await first(project, "noxfile.py"), "nox") : here("tox", await first(project, "tox.ini"), "tox");
    case "pods":
      return here("CocoaPods", "Podfile", "pod install");
    case "swift":
      return here("Swift", "Package.swift", "swift build");
    case "zig":
      return here("Zig", "build.zig", "zig build");
    default:
      return null; // it makes itself again, or nothing says how
  }
}

/** Python's version, from a name it gives its files: `x.cpython-312.pyc`, `python3.12`. */
export const pythonIn = (name) => {
  const m = /\.cpython-(\d)(\d+)\.(?:opt-\d\.)?pyc$/.exec(name) ?? /^python(\d)\.(\d+)$/.exec(name);
  return m ? `${m[1]}.${m[2]}` : null;
};
