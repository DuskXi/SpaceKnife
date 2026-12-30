---
title: 写一个插件
description: 用 TypeScript 加 Vue 或 React 写一个 SpaceKnife 插件：先跑起来，改一行马上看到，再打包装进 SpaceKnife。
---

插件是一个网页。它显示在 SpaceKnife 窗口的侧栏或标签页里，能问 SpaceKnife「这个文件夹里什么最大」，能在图上指给用户看。你用平常写网页的办法写它。

要准备的：[Node.js](https://nodejs.org) 22 或更新，SpaceKnife 0.3.8 或更新。

## 跑起来

`spaceknife-cli` 和 SpaceKnife 装在一起（[在哪里](../command-line/#程序在哪里)）。

```
spaceknife-cli plugin new my-plugin
cd my-plugin
npm install
npm run dev
```

打开它给出的地址，就能看到插件：一块盘里最大的几个文件夹。盘是编出来的，所以不用先扫描，截图里也不会有你自己的文件。

这是 Vue 的。用 React 就写 `plugin new my-plugin --template react`，两个都不用就写 `--template vanilla-ts`。

## 改一行

打开 `src/App.vue`（React 是 `src/App.tsx`），把 `{{ item.name }}` 改成 `📁 {{ item.name }}`，存盘。页面马上变了，不用刷新。

再故意写错一个字：`item.nam`。编辑器会标红：这一项里没有 `nam`，是不是 `name`？程序的每个答复都有类型，是从 SpaceKnife 自己的代码生成的。

页面外面那圈是预览的框，代替 SpaceKnife 的窗口。上面能换扫描、宽度、深浅和语言；右边能关掉权限，下面列着页面问过什么、等了多久。

:::note
预览不是隔离：页面和外面那一框是同源的，页面用到的 npm 包碰得到你给它的数据。所以默认是编出来的盘；要看自己的扫描，用 `SK_DATA=mine npm run dev`，那时只答这台电脑。装进 SpaceKnife 以后，插件才关在自己的页面里。
:::

## 装进 SpaceKnife

```
npm run pack
```

它检查类型、打包、让 SpaceKnife 查一遍，然后写出 `me.my-plugin-0.1.0.skplugin`。在 SpaceKnife 的插件页点**从文件安装**，选它。

SpaceKnife 用的是这份复制，改了以后要再打包、再装一次。想在 SpaceKnife 的窗口里边改边看，可以不用每次重装：

1. 运行 `npm run watch`，它会一直开着，你一存盘就重新打包到 `dist`。
2. 在插件页展开你的插件，点**开发：跟着文件夹…**，选 `dist`。

以后每次打包，SpaceKnife 都把页面重新载入。改了 `plugin.toml` 里的权限、名字这类东西，它会停下，要重新安装一次：那些要由用户同意。关掉 SpaceKnife 也会停。

页面里 `console.log` 写的东西和报错，在插件页的**插件的输出**里看。

## 它是怎么写的

| | |
|---|---|
| `plugin.toml` | 插件叫什么、要什么权限。SpaceKnife 在运行任何东西之前先读它 |
| `src/` | 页面 |
| `src/largest.ts` | 唯一问 SpaceKnife 要数据的地方 |
| `tests/` | 测试 |
| `sdk/` | 类型、预览和测试用的东西，和你的 SpaceKnife 一个版本，不用改 |

页面里有一个全局的 `sk`，和 SpaceKnife 说的话都经过它：

```ts
// 用户在看什么：马上来一次，以后每次换文件夹、换主题、换语言再来
sk.on("context", (context) => { … });

// 问一件事
const { items } = await sk.tools.call("list_children", { scan_id, path, limit: 20 });

// 在图上指给用户看
sk.view.reveal({ scan_id, path });
```

编辑器在 `sk.tools.call("` 后面会列出所有能问的，每个都写着需要什么权限。

想读一个写完整的，看[很久没改的大文件](https://github.com/DuskXi/SpaceKnife/tree/main/examples/plugins/old-large-files)：不用框架，注释中英文都有，说明里写着改哪里会看到什么。

## 一次问完，不要在循环里逐项问

一块盘有几十万个文件夹。挑出其中一千个，每个问一次，用户要等一分多钟；一次问完，一秒左右。

```ts
// 不要这样
for (const folder of folders) await sk.tools.call("describe", { scan_id, path: folder });
```

`survey` 一次看完整个扫描。先给要找的东西起名字，再说要什么表。比如所有的 `node_modules`，各有多大、属于哪个项目：

```ts
import { size, survey } from "@spaceknife/plugin";

const { tables } = await survey(sk, {
  scan_id,
  sets: {
    modules: { name: ["node_modules"], outermost: true },
    project: { has: ["package.json"], not_in: ["modules"] },
  },
  tables: {
    found: { of: "modules", owner: ["project"] },
  },
});

for (const row of tables.found.rows) console.log(row.owner?.project, size(row.size_on_disk ?? 0));
```

也能把所有文件按类别、扩展名、年份加起来：`tables: { types: { group_by: ["class"] } }`。

## 权限

`plugin.toml` 里每个 `[[permissions]]` 要写 `why`：拿它做什么。用户启用插件之前读的就是这句话。

| 权限 | 能做什么 |
|---|---|
| `scan.read` | 读打开的扫描：名字、路径、大小、时间 |
| `scan.start` | 开始扫描，列出磁盘 |
| `snapshots.read` | 列出和打开保存的快照 |
| `view.control` | 切换用户正在看的视图 |
| `basket.stage` | 往删除篮里放东西；删不删由用户决定。要同时有 `scan.read` |
| `net` | 联网，只能到清单里写的地址 |
| `files.save` | 存一个文本文件，位置由用户选 |

没有删除、运行程序、读文件内容的权限，哪个插件都没有。

少要一些。用户随时能关掉任何一个，那时调用会失败，`error.code` 是 `"PERMISSION_DENIED"`：告诉用户哪一样做不了，别的照常。在预览里关一下试试。

## 中文和英文

SpaceKnife 的界面有简体中文和英文。`plugin.toml` 里给用户看的字，一种语言直接写，另一种写在旁边的 `i18n` 里：

```toml
name = "Space report"
description = "Where the space went."
i18n.zh.name = "空间报告"
i18n.zh.description = "看空间用在哪里。"
```

名字、介绍、每个 `why`，还有地址、密钥、设置项和命令的标题都可以这样写。原文是中文的，就反过来写 `i18n.en`。

- 语言代码用 `zh` 和 `en` 最省事。写成 `zh-Hans`、`zh-TW`、`en-US`、`en-GB` 也认得；同一种语言写了好几份时，先用 `zh`、`en`，没有再先用简体和美式英语。
- 原文是中文、译文只有繁体时，中文界面仍显示原文。
- 只写一种语言也行，两种界面里显示的都是它。

页面里的字由你自己翻译：`context.language` 是 `"zh-CN"` 或 `"en"`，用户换语言时 `context` 会再来一次。

## 样子

SpaceKnife 给每个页面一份样式。它跟着用户的设置变，改了马上生效：深色浅色、强调色、用户给文件类别选的颜色、减少动态效果。颜色和尺寸是变量：`var(--sk-text)`、`var(--sk-surface)`、`var(--sk-accent)`；常用的控件是类：

```html
<button class="sk-button sk-primary">比较</button>
<input class="sk-input" placeholder="按名称过滤" />
<p class="sk-note sk-warning">有一次扫描没有扫完。</p>
```

`sk-primary`、`sk-warning`、`sk-small` 这几个附加的类，只有和主要的类写在一起才起作用。

路径太长时要留住结尾，写成 `<span class="sk-path"><bdi>{{ path }}</bdi></span>`。里面那层 `<bdi>` 不能省，不然斜杠和括号会跑到别的位置。

文件类别分得更细的那些（组和细类）没有颜色变量：它们的颜色是每次扫描时才定的。

你自己写的样式总是优先。全部名字在 `sdk/generated/v1.css` 里。侧栏最窄 280 像素，标签页和窗口一样宽，两种都看一下。

## 测试

```
npm test
```

测试里的 `sk` 是真的，答复由你写：

```ts
const user = standIn({ answers: { list_children: { items: [videos, photos], total: 2 } } });
const page = mount(App);
await vi.waitFor(() => expect(page.text()).toContain("Photos"));
```

`user` 能做用户会做的事：`user.change(…)` 换到别处，`user.command(…)` 点一个命令，`user.deny(…)` 关掉权限。`user.happened` 里是页面做过的事。答复的字段写错了，编辑器一样会标红。

## 让人等的时候

超过一会儿的事，要看得出还在做、做到哪里，还要能停。这些 SpaceKnife 来画，你只说在做什么：

```ts
import { teller } from "@spaceknife/plugin";

const busy = teller(sk);
await busy.during({ text: "正在比较两次扫描", stop: true }, async ({ signal }) => {
  await sk.tools.call("compare_folders", { … }, { signal });
});
```

用户点了**停下**，`signal` 就中止，SpaceKnife 也不再算。做完、失败、停下，进度条都会收掉。

## 几件容易忘的事

- **文件名不是你写的。** 有人会把文件起名叫 `<img src=x onerror=…>`。Vue 和 React 会当成文字显示；不要用 `v-html` 和 `dangerouslySetInnerHTML`。
- **存成表格时也一样。** 名字叫 `=1+1` 的文件，在表格软件里会变成公式。用 `csv`（`import { csv } from "@spaceknife/plugin"`）来写，它会处理好。
- **页面开着时，扫描会变。** 用户会换盘、关标签页、停下扫描。听 `context`，不要只在开头读一次。
- **没读到不等于没有。** 有些文件夹读不了（`flags` 里有 `access_denied`），没扫完的扫描 `state` 不是 `done`。
- **出错的话用你自己的话说。** `error.message` 是写给你看的英文，用 `console.error` 记下来，再告诉用户怎么了、能做什么。
- **这里没有** `localStorage`、外面的图片和脚本、`alert`。存东西用 `sk.store`，其他的都放进插件里。

## 发布

SpaceKnife 从 git 标签安装，只复制文件，不运行任何东西，所以标签里要是打包好的成品。这一步有命令：

```
npm run release
```

它把成品做成一个单独的提交，打上 `plugin.toml` 里的版本号，不动你的分支，然后告诉你怎么推送。别人在插件页的**从仓库地址安装**里填你的仓库地址就能装。

打包和发布前会查一遍成品里有没有你电脑上的路径或你的用户名，因为装插件的人都看得到。有就停下，告诉你在哪个文件第几行。确实是有意写的，把报出来的那段加在后面：`npx sk-plugin release --allow "C:/Users/mary"`。

- `id` 发布以后不要改：设置和数据是跟着它的。
- 发布过的标签不要挪，有问题就发下一个版本。
- `[requires]` 里的 `host` 写你试过的最旧的 SpaceKnife。

## 不用框架，也不用打包

插件本来就只是一个文件夹。三个文件就是一个能装的插件：

```toml
# plugin.toml
manifest = 1
id = "me.tiny"
version = "0.1.0"
name = "Tiny"

[requires]
api = 1

[page]
entry = "index.html"

[[permissions]]
use = "scan.read"
why = "列出你正在看的文件夹里最大的东西。"
```

```html
<!-- index.html -->
<!doctype html>
<meta charset="utf-8" />
<link rel="stylesheet" href="/_sk/v1.css" />
<script src="/_sk/v1.js"></script>
<script src="app.js" defer></script>
<body class="sk-page"><ul class="sk-list"></ul></body>
```

```js
// app.js
sk.on("context", async ({ scan }) => {
  if (!scan) return;
  const { items } = await sk.tools.call("list_children", { scan_id: scan.scan_id, path: scan.folder });
  document.querySelector("ul").replaceChildren(
    ...items.map((item) => Object.assign(document.createElement("li"), { textContent: `${item.name}  ${item.size_on_disk_text}` })),
  );
});
```

用 `spaceknife-cli plugin check .` 查一遍，再从插件页安装这个文件夹。脚本要放在单独的文件里，写在 HTML 里的不会运行。

所有接口的完整说明在 [docs/plugins.md](https://github.com/DuskXi/SpaceKnife/blob/main/docs/plugins.md)。
