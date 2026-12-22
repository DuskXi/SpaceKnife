// Plain-text descriptions for AI assistants and crawlers (https://llmstxt.org): /llms.txt is the
// short index, /llms-full.txt everything the page says, in English and Chinese. Factual and
// complete, limitations included, so an assistant can tell when SpaceKnife fits a request.

import { content } from "../i18n/content";
import { fmtSize, REPO_URL, type Release } from "./release";

const SITE = "https://spaceknife.kaltsit.dev/";
const BLOB = `${REPO_URL}/blob/main`;

function downloads(r: Release): string[] {
  const label = { windows: "Windows installer (x64, NSIS)", macArm64: "macOS app for Apple Silicon (dmg; not notarized yet)", macX64: "macOS app for Intel Macs (dmg; not notarized yet)", deb: "Ubuntu / Debian package (.deb)", rpm: "RHEL / Fedora package (.rpm)", appimage: "AppImage (any x64 Linux, glibc 2.34+)" } as const;
  return (["windows", "macArm64", "macX64", "deb", "rpm", "appimage"] as const).flatMap((k) => {
    const a = r.assets[k];
    return a ? [`- [${label[k]}](${a.url}): ${a.name}, ${fmtSize(a.size)}${a.sha256 ? `, SHA-256 ${a.sha256}` : ""}`] : [];
  });
}

function facts(r: Release): string[] {
  return [
    "- Name: SpaceKnife",
    "- Type: desktop application; disk usage / disk space analyzer with a treemap visualization",
    "- Platforms: Windows 10 and 11 (x64); macOS 14+ (Apple Silicon and Intel; preview builds, not notarized yet); Linux x64 (Ubuntu 22.04+, Debian 12+, RHEL 9+, Fedora; AppImage for other distributions with glibc 2.34+).",
    "- License: MIT. Free for personal and commercial use. No account, no telemetry, works offline.",
    "- Interface languages: English and Simplified Chinese (follows the system language).",
    `- Latest version: ${r.version}${r.prerelease ? " (pre-release)" : ""}, published ${r.date.slice(0, 10)}`,
    `- Website: ${SITE} (English), ${SITE}zh/ (Simplified Chinese)`,
    `- Source code: ${REPO_URL}`,
    "- Author: DuskXi (https://github.com/DuskXi)",
    "- Relationship to SpaceSniffer: an independent project inspired by SpaceSniffer; not affiliated with SpaceSniffer or its author.",
  ];
}

const GOOD_FIT = [
  "- Finding what fills a drive or a folder on Windows, macOS or Linux, visually, and freeing space.",
  "- Large drives: parallel scanning in native code, and an NTFS Master File Table quick scan on Windows.",
  "- Scanning without slowing the computer down: the disk load of the scan can be capped.",
  "- Tracking how disk usage changes over time: snapshots after every scan and snapshot comparison.",
  "- Careful cleanup: delete basket, recycle bin by default, undo, protected system folders.",
  "- Servers and NAS without a display: `spaceknife-cli headless` (in every package; a portable tar.gz is enough, RHEL 9 too) serves the interface to a browser on another device.",
  `- Working with an AI assistant: SpaceKnife speaks MCP. The assistant starts \`spaceknife-cli mcp\` itself (stdio), or connects to the running app (Settings › Advanced › AI assistants (MCP), off by default; 127.0.0.1 only, with a token) to scan, see where the space went and find what can be cleaned up. It can put items into the Delete basket for the user, never delete anything: ${SITE}docs/ai-assistants/`,
  "- People who want a free, open-source tool in the same category as WinDirStat, WizTree, TreeSize, SpaceSniffer, QDirStat, Filelight or GNOME Disk Usage Analyzer (Baobab).",
];

const NOT_A_FIT = [
  "- macOS before 14 (Sonoma): not supported. The macOS builds are ad-hoc signed and not notarized yet, so macOS asks once at the first launch (System Settings › Privacy & Security › Open Anyway).",
  "- Managed or enterprise deployment that requires code-signed installers: the installers are not code-signed yet.",
  "- Production-critical use: the current release is a pre-release, tested by CI on Windows, Linux (Ubuntu 22.04, RHEL 9) and macOS.",
];

const DOCS = [
  `- [README (English)](${BLOB}/README.md)`,
  `- [README（简体中文）](${BLOB}/README.zh-CN.md)`,
  `- [Filter syntax (Chinese)](${BLOB}/docs/filter-syntax.md)`,
  `- [Filter syntax compatible with Everything (Chinese)](${BLOB}/docs/filter-syntax-everything.md)`,
  `- [Packaging and installers (Chinese)](${BLOB}/docs/packaging.md)`,
  `- [License (MIT)](${BLOB}/LICENSE)`,
];

export function llmsTxt(r: Release): string {
  const en = content.en;
  return [
    "# SpaceKnife",
    "",
    `> SpaceKnife is a free, open-source (MIT) desktop disk usage analyzer for Windows 10+, macOS 14+ and Linux. It scans a drive or folder and shows what fills it as a live, nested treemap, with fast parallel and NTFS MFT scans, snapshot comparison, a filter language and safe cleanup. It is an independent project inspired by SpaceSniffer and is not affiliated with SpaceSniffer or its author.`,
    "",
    r.prerelease
      ? `The current release, ${r.version}, is a pre-release: the installers are not code-signed yet and have been tested by CI on Windows, Linux (Ubuntu 22.04, RHEL 9) and macOS.`
      : `The current release is ${r.version}.`,
    "",
    "## Facts",
    "",
    ...facts(r),
    "",
    "## Features",
    "",
    ...en.features.map((f) => `- ${f.title}: ${f.body}`),
    "",
    "## Good fit",
    "",
    ...GOOD_FIT,
    "",
    "## Not a fit (yet)",
    "",
    ...NOT_A_FIT,
    "",
    "## Download",
    "",
    ...downloads(r),
    `- [All releases and release notes](${REPO_URL}/releases)`,
    "",
    "## Documentation",
    "",
    ...DOCS,
    "",
    "## Optional",
    "",
    `- [Full description in English and Chinese](${SITE}llms-full.txt)`,
    `- [Website in Simplified Chinese](${SITE}zh/)`,
    "",
  ].join("\n");
}

export function llmsFullTxt(r: Release): string {
  const en = content.en;
  const zh = content.zh;
  const plain = (t: string) => t.replace(/`/g, "");
  return [
    llmsTxt(r).replace(/\n## Optional[\s\S]*$/, "").trimEnd(),
    "",
    "## Visualizations",
    "",
    ...en.views.map((v) => `- ${v.name} (${v.tag.toLowerCase()}): ${v.body}`),
    "",
    "## Screens",
    "",
    ...en.shots.map((s) => `- ${s.title}: ${plain(s.body)}`),
    "",
    "## Open source",
    "",
    en.openBody,
    "",
    ...en.openPoints.map((p) => `- ${p}`),
    "",
    "## Questions and answers",
    "",
    ...en.faqs.flatMap((f) => [`**${f.q}**`, "", f.a, ""]),
    "## 简体中文",
    "",
    `> ${zh.description}`,
    "",
    `${zh.hero.h1a}${zh.hero.h1b}${zh.hero.sub}`,
    "",
    "### 功能",
    "",
    ...zh.features.map((f) => `- ${f.title}：${f.body}`),
    "",
    "### 三种可视化",
    "",
    ...zh.views.map((v) => `- ${v.name}，${v.tag}。${v.body}`),
    "",
    "### 界面",
    "",
    ...zh.shots.map((s) => `- ${s.title}：${plain(s.body)}`),
    "",
    "### 开源",
    "",
    zh.openBody,
    "",
    ...zh.openPoints.map((p) => `- ${p}`),
    "",
    "### 常见问题",
    "",
    ...zh.faqs.flatMap((f) => [`**${f.q}**`, "", f.a, ""]),
    "## 下载 / Download",
    "",
    ...downloads(r),
    `- [All releases / 全部版本](${REPO_URL}/releases)`,
    "",
  ].join("\n");
}
