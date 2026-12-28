// Caches that all projects share. The plugin shows where they are and the tool's own command; it runs
// nothing and doesn't offer to delete the folders. What each command does was checked against the
// tools' documentation in December 2026 (docs/plugin-dev-cleanup.md, section 5).
//
//   at        how the folder's path ends; `file`: how the file is called
//   commands  the tool's own, to be copied; none: the tool has none

import { pattern } from "./paths.js";

export const CACHES = [
  { id: "cargo", title: "Cargo 的下载缓存", at: [".cargo/registry", ".cargo/git"], commands: [], text: "下载过的 crate 和 git 依赖。稳定版的 cargo 没有清理它的命令；1.88 起它自己会删掉久没用到的：要重新下载的 3 个月，能在本机重新生成的 1 个月。" },
  { id: "npm", title: "npm 的缓存", at: ["AppData/Local/npm-cache", ".npm"], commands: ["npm cache clean --force"], text: "下载过的包。npm 的文档说平时不用清，只有要腾空间时才有必要；清了以后再装要重新下载。" },
  { id: "pnpm", title: "pnpm 的仓库", at: ["AppData/Local/pnpm/store", ".local/share/pnpm/store", "Library/pnpm/store", ".pnpm-store"], commands: ["pnpm store prune"], text: "各个项目的 node_modules 硬链接到这里。这条命令只删没有项目在用的包，所以先清 node_modules，再运行它。" },
  { id: "yarn", title: "Yarn 经典版的缓存", at: ["AppData/Local/Yarn/Cache", ".cache/yarn", "Library/Caches/Yarn"], commands: ["yarn cache clean"], text: "下载过的包，这条命令全部清掉。再装要重新下载。" },
  { id: "berry", title: "Yarn 2 以上的缓存", at: [".yarn/berry/cache"], commands: ["yarn cache clean --mirror"], text: "几个项目共用的下载缓存。不带 --mirror 时只清当前项目自己的那一份。" },
  { id: "bun", title: "Bun 的缓存", at: [".bun/install/cache"], commands: ["bun pm cache rm"], text: "下载过的包，这条命令全部清掉。再装要重新下载。" },
  { id: "deno", title: "Deno 的缓存", at: ["AppData/Local/deno", ".cache/deno", "Library/Caches/deno"], commands: ["deno clean"], text: "下载过的模块和编译结果，这条命令全部清掉。" },
  { id: "uv", title: "uv 的缓存", at: ["AppData/Local/uv/cache", ".cache/uv"], commands: ["uv cache prune", "uv cache clean"], text: "prune 只删不再用到的，clean 全部删掉。uv 的文档写明：不要直接改动或删除这个文件夹里的东西。" },
  { id: "pip", title: "pip 的缓存", at: ["AppData/Local/pip/cache", ".cache/pip", "Library/Caches/pip"], commands: ["pip cache purge"], text: "下载过的包和编译好的 wheel，这条命令全部清掉。再装要重新下载或编译。" },
  { id: "conda", title: "conda 的包缓存", at: ["anaconda3/pkgs", "miniconda3/pkgs", "miniforge3/pkgs", "mambaforge/pkgs", ".conda/pkgs"], commands: ["conda clean --all --dry-run", "conda clean --all"], text: "第一条只列出会删什么。各个环境和这里是同一份文件（硬链接），所以腾出来的可能比写的少。" },
  { id: "go-mod", title: "Go 的模块缓存", at: ["go/pkg/mod"], commands: ["go clean -modcache"], text: "下载过的模块，这条命令全部清掉。里面的文件夹是只读的，直接删可能删不掉。" },
  { id: "go-build", title: "Go 的编译缓存", at: ["AppData/Local/go-build", ".cache/go-build", "Library/Caches/go-build"], commands: ["go clean -cache"], text: "Go 自己会定期删掉久没用到的，它的文档说平时不用清。清了以后第一次编译会慢。" },
  { id: "gradle", title: "Gradle 的缓存", at: [".gradle/caches", ".gradle/wrapper/dists"], commands: [], text: "依赖、编译缓存和下载的 Gradle。没有清理它的命令；Gradle 自己会删掉久没用到的：下载的 30 天，生成的 7 天。" },
  { id: "maven", title: "Maven 的本地仓库", at: [".m2/repository"], commands: [], text: "下载过的依赖，没有清空它的命令。用 mvn install 装进去的你自己的包也在里面，那些别处下载不到。" },
  { id: "nuget", title: "NuGet 的包", at: [".nuget/packages", "AppData/Local/NuGet/v3-cache", ".local/share/NuGet"], commands: ["dotnet nuget locals all --list", "dotnet nuget locals all --clear"], text: "第一条列出位置，第二条全部清掉，再编译时要重新下载。没有「只清不用的」这种命令。" },
  { id: "pods", title: "CocoaPods 的缓存", at: ["Library/Caches/CocoaPods"], commands: ["pod cache clean --all"], text: "下载过的 Pod，这条命令全部清掉。再装要重新下载。" },
  { id: "xcode", title: "Xcode 的 DerivedData", at: ["Library/Developer/Xcode/DerivedData"], commands: [], text: "各个 Xcode 项目的编译产物和索引都在这。没有一次清掉它的命令；打开一个项目，用 Product › Clean Build Folder 清它自己的那一份。" },
  { id: "brew", title: "Homebrew 的下载", at: ["Library/Caches/Homebrew", ".cache/Homebrew"], commands: ["brew cleanup --dry-run", "brew cleanup --prune=all"], text: "第一条只列出会删什么。第二条除了下载的安装包，还会删掉已安装软件的旧版本。" },
  { id: "ccache", title: "ccache 的缓存", at: [".ccache", ".cache/ccache", "AppData/Local/ccache"], commands: ["ccache --clear"], text: "C、C++ 的编译结果，这条命令全部清掉，之后第一次编译会慢。" },
  { id: "sccache", title: "sccache 的缓存", at: [".cache/sccache", "AppData/Local/Mozilla/sccache", "Library/Caches/Mozilla.sccache"], commands: [], text: "编译结果。没有清理它的命令；它有上限，默认 10 GB，用环境变量 SCCACHE_CACHE_SIZE 改。" },
  { id: "docker", title: "Docker 的数据", at: ["AppData/Local/Docker/wsl", "com.docker.docker/Data", "/var/lib/docker", ".local/share/docker"], commands: ["docker system df", "docker system prune"], text: "镜像、容器、卷和构建缓存。第一条列出各占多少；第二条删掉停下的容器、没用到的网络、没有名字的镜像和没用到的构建缓存，默认不动卷。在 Windows 上，清理以后虚拟盘文件不会自己变小。" },
  { id: "wsl", title: "WSL 里的 Linux", file: "ext4.vhdx", commands: ["wsl --list --verbose"], text: "这不是缓存，是一整个 Linux 的虚拟盘，你在里面的文件都在这。要腾空间，先在那个 Linux 里清理；清理以后这个文件不会自己变小。微软的文档建议不要用 Windows 的工具改动它。" },
];

/** The query that finds them all; a folder in another one of them is not listed again. One expression for
 *  all the ends: a condition for each would make the search read every path of the scan as many times. */
export const cacheQuery = () => {
  const ends = CACHES.flatMap((c) => c.at ?? []).map((at) => at.replace(/^\//, "").split("/").map(pattern).join("[\\\\/]"));
  const files = CACHES.flatMap((c) => c.file ?? []).map((name) => `<file:wfn:${name}>`);
  return `folder:<regex:path:"[\\\\/](?:${ends.join("|")})$">|${files.join("|")}`;
};

/** Which of them a path is; null: none. */
export function cacheAt(path) {
  const p = path.replaceAll("\\", "/").toLowerCase();
  const ends = (at) => p.endsWith(`/${at.replace(/^\//, "")}`.toLowerCase());
  return CACHES.find((c) => (c.at ?? [c.file]).some(ends)) ?? null;
}
