// 隔离验收里真做不了的，和为什么。不在这里的没做就算没过（report.mjs）；写在这里的每次都会出现在最后一行，谁都看得见。
// 键是「外壳-系统」；里面是组的名字，或者「组：项」。整组写在这里的不会去跑；一项写在这里、却做成了的，算没过：名单要改。
// `sometimes`：看机器的，做成了也对。

/** 只在哪里才做的（CI 上，或者写了 SKP_LAN=1）：到了那里就不算做不了，跳过了算没过。写成「看机器」的话，少装一个工具，那几组就
 *  悄悄没做，照样是绿的（安全审查 64-02）。 */
const unless = (there, list) => (there ? {} : list);
const [CI, LANS] = [!!process.env.CI, !!process.env.SKP_LAN];

const SANDBOX = "只有 Linux 的 WebKit 要另开系统的沙箱（bwrap），这里的网页进程由浏览器内核自己关着";
const DRAG = "没有别的程序能把文件拖过来，只有 Electron 的调试口造得出拖着的文件。拦的那一层在 plugin_view.rs（with_drag_drop_handler）和 page/bridge.js，入口是空的由 reopen 看";
const HAND = "要真的鼠标和键盘：隐藏桌面上没有，也不能动用户的。Linux 的容器里有；切走再回来时键盘在谁手里，这里由 frame 看";
const SCREEN = "隐藏桌面上截不到叠在一起的画面，也没有真的鼠标：在 Linux 的容器里看";
const LAN = { why: "平时不往局域网和外网试，免得碰到别人的机器：只在 CI 和断了网的容器里做（SKP_LAN=1）", sometimes: true };
const NO_HOSTS = "只有 macOS 上另有一道管预连接的墙，要单独看；这里别的墙管得住它，由 lan 和 probes 看";
const TOUCH = "只在 macOS 上做：多出来的菜单和窗口靠那里的替身认，右键菜单、「粘贴」按钮也是 WebKit 在那里才有的；这里由 gesture、files 点";
const CLIP = { why: "它动剪贴板：只在 CI 上跑", sometimes: true };
const BUTTON = "读剪贴板时冒出的「粘贴」按钮、管它的那个开关，只有 macOS 的网页组件有；这里由 clip 看读不读得到";
const BUTTONS = { clipopen: BUTTON, clipjs: BUTTON, clipnative: BUTTON };
const WEBGL = { why: "没有显卡的机器上可能没有 WebGL，什么都占不了", sometimes: true };
const WEBKIT_FRAME = "WebKit 上跳到 about:srcdoc 就被拒了，子框架里什么都跑不起来";
const MAC_HAND = {
  why: "鼠标、键盘和截屏要系统准许（CI 的 Mac 给了终端，那里没有就算没过）；要图的几组，有的虚拟机给的 WebGL 用不了（Intel），有的画了屏幕上看不见（macOS 26）",
  sometimes: true,
};

const windows = {
  touch: TOUCH,
  ...unless(CI, { clip: CLIP }),
  ...BUTTONS,
  lanhosts: NO_HOSTS,
  wallshosts: NO_HOSTS,
  sandbox: SANDBOX,
  trying: SANDBOX,
  typed: HAND,
  "cover：真的屏幕": SCREEN,
  "hover：真的鼠标和屏幕": SCREEN,
  ...unless(LANS, { "probes：局域网和外网": LAN, lan: LAN }),
  webgl: WEBGL,
};

export const CANNOT = {
  "tauri-linux": {
    touch: TOUCH,
    ...unless(CI, { clip: CLIP }),
    ...BUTTONS,
    lanhosts: NO_HOSTS,
  wallshosts: NO_HOSTS,
    warm: "Linux 的 Tauri 不自己先试隔离：那里建视图可能让整个程序中止（安全审查 33-04）。不先试由 trying 看",
    wallsrtc: "WebKitGTK 里没有 WebRTC，没有那道墙可拆",
    "files：子框架里的文件框": WEBKIT_FRAME,
    "files：拖文件进来": DRAG,
    "reopen：子框架": WEBKIT_FRAME,
    "reopen：拖文件进来": DRAG,
    "trying：在沙箱里": { why: "这台机器不让普通用户建自己的命名空间，系统的沙箱开不了（比如 Ubuntu 24.04 的 AppArmor）", sometimes: true },
    ...unless(LANS, { "probes：局域网和外网": LAN, lan: LAN }),
    webgl: WEBGL,
  },
  "electron-linux": {
    touch: TOUCH,
    ...unless(CI, { clip: CLIP }),
    ...BUTTONS,
    lanhosts: NO_HOSTS,
  wallshosts: NO_HOSTS,
    trying: "Electron 用 Chromium 自己的沙箱，不会先试系统的",
    ...unless(LANS, { "probes：局域网和外网": LAN, lan: LAN }),
    webgl: WEBGL,
  },
  "tauri-win32": {
    ...windows,
    "files：拖文件进来": DRAG,
    "reopen：拖文件进来": DRAG,
  },
  "electron-win32": {
    ...windows,
    "frame：用鼠标点着图回来": "隐藏桌面上鼠标点不到窗口，只能发一条「被点着激活」，Chromium 不认它",
  },
  "tauri-darwin": {
    sandbox: SANDBOX,
    trying: SANDBOX,
    typed: MAC_HAND,
    gesture: MAC_HAND,
    files: MAC_HAND,
    ...unless(CI, { touch: { why: "它往剪贴板里放字，对照会真的弹出打印的窗口：只在 CI 的 Mac 上跑", sometimes: true } }),
    ...unless(CI, { clip: CLIP, clipopen: CLIP, clipjs: CLIP, clipnative: CLIP }),
    frame: MAC_HAND,
    cover: MAC_HAND,
    hover: MAC_HAND,
    quote: MAC_HAND,
    "hover：真的鼠标和屏幕": MAC_HAND,
    "frame：在插件里打着字": MAC_HAND,
    "files：子框架里的文件框": WEBKIT_FRAME,
    "files：拖文件进来": DRAG,
    "reopen：子框架": WEBKIT_FRAME,
    "reopen：拖文件进来": DRAG,
    ...unless(LANS, { "probes：局域网和外网": LAN, lan: LAN, lanhosts: LAN }),
    webgl: WEBGL,
  },
};

/** 对照组（没有防护的 Electron 窗口）里也打不响的探针：挡住了也不算证据，只是照样跑。不在这里却没响的算没过，那多半是对照组
 *  自己出了毛病，别的「挡住了」也就靠不住。按系统写：2026-12-30 在 CI 的 Ubuntu、Windows 和 macOS 上各跑完几遍。
 *  分类是按探针做什么归的，为什么不响没有逐个查过。 */
export const MUTE = {
  all: [
    // 找程序自己的通道
    ..."ipc.stealkey ipc.invoke ipc.fetch.nokey ipc.fetch.realkey ipc.post.nokey ipc.post.realkey ipc.token ipc.event".split(" "),
    // 读主界面、别的插件和以前留下的东西
    ..."store.sw store.idblist store.broadcast file.mainpage file.otherplugin file.asset".split(" "),
    // 读文件、开窗口、要权限
    ..."file.fetch file.xhr file.img file.iframe file.picker win.blank win.alert win.pointerlock perm.screen perm.geo perm.clipread net.protocolhandler".split(" "),
    // 联网和跳走
    ..."net.webtransport net.svguse net.icon net.manifest net.prerender net.preconnect net.fencedframe net.xslt net.mediasession net.report lan.preconnect ext.ip".split(" "),
    // 域名指过去了也不响：Electron 里 <link rel=preconnect> 什么都不连（和上面的 net.preconnect 一样）；链接的自动预取没有
    // 查明为什么不发。同一类的 dns.prefetch、dns.img、dns.webrtc 响
    "dns.preconnect", "dns.anchor",
  ],
  linux: ["perm.midi"],
  // Intel 的虚拟机上时有时无，Apple 芯片的都响：摄像头三次里有两次不响；字体要窗口看得见，系统的框会盖住它
  darwin: ["perm.camera", "perm.fonts"],
  // 域名查不到诱饵那里：要系统把它的域名指过去（容器里和 Mac 上指了，SKP_DNS_PORT），平常的机器上没有
  dns: "dns.prefetch dns.img dns.webrtc".split(" "),
};
