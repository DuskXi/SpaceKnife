# 很久没改的大文件

[English](README.md)

一个小而完整的 SpaceKnife 插件，写出来是给人读的。它列出你正在看的文件夹里，最大的、又很久没有改动过的文件。指着一个，图上就亮起来；点一下，图就跟过去。

![SpaceKnife 窗口侧边的插件：一列又大又久没改的文件，每个有一条占比；鼠标指着的那个在图上亮着](../../../docs/images/plugins/old-large-files.png)

纯 TypeScript，不用框架。每条注释都有中英文。

这个例子是用来读的。要开一个自己的插件，用模板 `vanilla-ts`，样子一样，内容更少（见[变成你自己的](#变成你自己的)）。

## 五分钟跑起来

要准备：

- [Node.js](https://nodejs.org) 22 或更新
- [SpaceKnife](https://spaceknife.kaltsit.dev/zh/) 0.3.8 或更新

**1. 拿到文件。** 用 git：

```
git clone --depth 1 https://github.com/DuskXi/SpaceKnife
cd SpaceKnife/examples/plugins/old-large-files
npm install
```

不用 git：在 GitHub 上点 **Code › Download ZIP**，解压，在里面运行后两行。这个文件夹要和仓库的其他部分放在一起才行。

**2. 说明 `spaceknife-cli` 在哪里。** 它是和 SpaceKnife 一起装上的，开发时由它来回答插件的提问。

Windows，在 PowerShell 里：

```powershell
$env:SPACEKNIFE_CLI = "$env:LOCALAPPDATA\Programs\SpaceKnife\spaceknife-cli.exe"
```

Windows，在命令提示符里：

```bat
set SPACEKNIFE_CLI=%LOCALAPPDATA%\Programs\SpaceKnife\spaceknife-cli.exe
```

macOS：

```
export SPACEKNIFE_CLI=/Applications/SpaceKnife.app/Contents/MacOS/spaceknife-cli
```

Linux 上用 deb、rpm 装的，这一步不用做。用的是便携版，或者装给了所有用户，位置就不一样：[都在哪里](https://spaceknife.kaltsit.dev/zh/docs/command-line/#程序在哪里)。这句话只对这一个终端窗口有效。`npm run dev` 和 `npm run pack` 都要用它，所以换一个窗口就要再说一遍。

**3. 启动。**

```
npm run dev
```

打开它给出的地址 `http://localhost:5173/`。这个页面叫预览，中间是插件：它一共找到 72 个文件，是备份和家庭影片，列出其中最大的 20 个。这块盘是编出来的（和上面图里的不是同一块），所以不用先扫描自己的硬盘。

插件周围的部分代替 SpaceKnife 的窗口。上面能换扫描、宽度、深浅和语言；右边能关掉权限，再下面列着页面问过什么。每样都试一下，看看插件怎么说。预览里没有图：指着一个文件、点一下、按那个按钮，都只会在列表里多一行（`hover`、`reveal`、`show`）。

要停下来，在终端窗口里按 <kbd>Ctrl</kbd>+<kbd>C</kbd>。

## 每个文件是干什么的

| 文件 | 做什么 |
|---|---|
| `plugin.toml` | 插件运行之前 SpaceKnife 就知道的事：名字，权限和理由，一个设置 |
| `index.html` | 空的页面 |
| `src/main.ts` | 决定显示什么、什么时候重新去找。**从这里读起** |
| `src/files.ts` | 向 SpaceKnife 提的所有问题 |
| `src/page.ts` | 画列表；把点击和鼠标转告给图 |
| `src/texts.ts` | 页面上的每一句话，中英文 |
| `src/style.css` | SpaceKnife 自带的样式里没有的那一点 |
| `tests/plugin.test.ts` | 用户会做什么、看到什么，不用 SpaceKnife 就能试 |

`package.json`、`tsconfig.json`、`vite.config.ts` 是给工具用的，每个插件里都差不多。`.npmrc` 只有在这个仓库里才用得着。

## 改一点试试

让 `npm run dev` 一直开着。一存盘，页面上就有了。每试完一条就改回来，再试下一条，这样看得清是哪一处起的作用。

| 在哪里 | 改什么 | 会看到 |
|---|---|---|
| `src/texts.ts` | 把 `zh` 里的 `showOnlyThese: "图上只显示这些"` 换成你自己的话 | 按钮上的字变了。英文的在 `en` 里 |
| `src/page.ts` | `--sk-chart-1` 改成 `--sk-chart-2` | 占比条从蓝色变成橙色，深色浅色下都是 |
| `src/files.ts` | `LARGE = "100 MB"` 改成 `"20 MB"` | 72 个文件变成 2,227 个，多了照片和音乐。列表上面那句话也跟着写 20 MB |
| `src/files.ts` | `MOST_ROWS = 20` 改成 `5` | 只剩五个，下面写着「上面是其中最大的 5 个。」 |
| `plugin.toml` | `default = "1y"` 改成 `"6mon"`，再刷新浏览器页面 | 最前面是一个 84.1 GB 的磁盘映像。改成 `"2y"` 就一个都没有，页面会说明 |

**再大一点的：显示每个文件在哪个文件夹。** 列表里写着 `image-006.bak`，但没说它在哪里。每个文件都有 `path`，那就把日期换成文件夹。在 `src/page.ts` 的 `row` 里，把 `const changed =` 开头的那一行换成这两行：

```ts
  const slash = Math.max(file.path.lastIndexOf("\\"), file.path.lastIndexOf("/"));
  const changed = file.path.slice(0, slash);
```

存盘，每个名字下面就是它的文件夹。现在另开一个终端窗口运行 `npm test`：有一个测试不过，因为它还等着看到日期。测试就是干这个的。在 `tests/plugin.test.ts` 里找到 `Changed May 15, 2024`，换成 `S:\\Videos`，一共两处，就又全过了。

**给设置加一个选项：三年。** 有哪些选项写在 `plugin.toml` 里，它们在页面上怎么说写在 `src/texts.ts` 里，所以要改两处：

1. `plugin.toml`，在 `"2y"` 那一行下面加：`{ value = "3y", title = "Three years", i18n.zh.title = "三年" },`
2. `src/texts.ts`，两种语言各有一行 `periods`，分别加上 `"3y": "three years"` 和 `"3y": "三年"`。

这个值是 SpaceKnife [过滤式](https://spaceknife.kaltsit.dev/zh/docs/filtering/)里时间的写法。忘了第二处，页面上就会写着「3y」，`npm test` 也会告诉你。想在预览里看到，把它暂时写成 `default`。

## 加一种语言

以日语为例：

1. 在 `src/texts.ts` 里，把 `const zh: Texts = {` 到它的 `};` 复制一份，改名叫 `ja`，翻译好。漏了哪一行，编辑器和 `npm run check` 会告诉你。
2. 还是这个文件，把它加进名单：`const languages: Record<string, Texts> = { en, zh, ja };`
3. 在 `plugin.toml` 里加一节 `[i18n.ja]`，写 `name` 和 `description`；每个 `i18n.zh.…` 旁边再写一个 `i18n.ja.…`。没有翻译的会显示英文。

SpaceKnife 自己现在只有中文和英文。你加的第三种语言，等 SpaceKnife 有了它才会用上。现在就想看看页面的样子，把第 2 步暂时写成 `{ en: ja, zh }`，在预览里选 **English**。

## 打包，装进去

在说过 `SPACEKNIFE_CLI` 的终端窗口里（前面第 2 步）：

```
npm run pack
```

它检查类型，把插件打包到 `dist`，让 SpaceKnife 查一遍，然后写出 `lenny.old-large-files-1.0.0.skplugin`。

1. 在 SpaceKnife 里打开**设置 › 插件**，在**从文件安装**那里点**选文件…**，选它。
2. SpaceKnife 会说明这个插件能做什么，每样权限前面有一个勾。「插件作者的说法」后面的话，就是 `plugin.toml` 里的 `why`。点**安装并启用**。
3. 回到一次扫描的标签，点窗口右上角插件的图标。

那个设置叫**多久没改算久**，也在**设置 › 插件**里：点插件旁边的**详情**。

SpaceKnife 用的是一份复制，改了以后要再打包、再装一次。也可以让它跟着你：运行 `npm run watch`，在插件的**详情**里点**开发：跟着文件夹…**，再点**确定**，选 `dist`。以后一存盘，SpaceKnife 的窗口里马上就变。

## 变成你自己的

这个例子是 SpaceKnife 仓库的一部分，要靠着它才能用。你自己的插件要有自己的文件夹。在这个仓库外面用模板开一个，再把例子的文件盖上去：

1. 到你平时放项目的文件夹里，用前面那个变量开一个新的。在 PowerShell 里：

   ```powershell
   & $env:SPACEKNIFE_CLI plugin new my-old-files --template vanilla-ts
   ```

   在 macOS 和 Linux 上：

   ```
   "${SPACEKNIFE_CLI:-spaceknife-cli}" plugin new my-old-files --template vanilla-ts
   ```

2. 在 `my-old-files` 里删掉 `src` 和 `tests`，从例子里把 `src`、`tests`、`index.html`、`icon.svg`、`plugin.toml` 复制过去。`package.json` 和 `sdk` 文件夹保持模板写的样子，不用动。
3. 在 `plugin.toml` 里改这些：`id`；`author`；`name` 和 `description`，最上面和 `[i18n.zh]` 下面**两处都要改**；`version` 改成 `"0.1.0"`；第一行改成 `#:schema ./sdk/generated/plugin.schema.json`。
4. 在 `README.md` 里写几句你自己的话，它会一起放进插件里。
5. 在 `my-old-files` 里运行 `npm install`，再运行 `npm run dev`。例子的预览还开着的话，先停掉。（你自己的插件会记住 `spaceknife-cli` 在哪里，在那里不用再说。）

**要发布的话**，把所有文件提交到你自己的 git 仓库，然后：

```
npm run release
```

它跑测试、打包，把成品放进一个 git 标签（tag），标签名就是 `plugin.toml` 里的 `version`，再告诉你用哪条命令推送。之后别人在**设置 › 插件**的**从仓库地址安装**里填你的仓库地址就能装。出下一版之前先改 `version`；发布出去的标签不要再动。

这些的详细说明：[写一个插件](https://spaceknife.kaltsit.dev/zh/docs/write-a-plugin/)。

## 出了问题

| 遇到什么 | 为什么，怎么办 |
|---|---|
| PowerShell 说「在此系统上禁止运行脚本」 | Windows 不让 PowerShell 运行 `npm`。改写成 `npm.cmd`，比如 `npm.cmd run dev`，或者用命令提示符 |
| `npm install` 找不到 `packages/plugin-sdk` | 文件夹被单独复制出来了。回到仓库里用，或者看[变成你自己的](#变成你自己的) |
| `Can't run spaceknife-cli` | 第 2 步没做，或者是在另一个终端窗口里做的 |
| 预览开了，上面却没有扫描可选 | 同上。原因在右边的列表里，红色的 |
| 改了 `plugin.toml`，页面没有变 | 预览只在开始时读一次。刷新浏览器页面 |
| SpaceKnife 里还是旧的插件 | 它用的是那份复制：再打包、再装一次 |
| 调用失败，写着 `PERMISSION_DENIED` | `plugin.toml` 里没有要这个权限，或者用户把它关掉了。每个工具要什么权限，编辑器里会显示 |
| 自己写列表时，图上的高亮刚出来就灭了 | 每次来 `context`，你的列表都重画了，用户只是选中了什么也会来。`src/main.ts` 会先比一比 |
| 换文件夹换得快，冒出来的是上一个文件夹的列表 | 答复来晚了。`src/main.ts` 用 `current.abort()` 停掉上一次的提问 |
| 说「没有」，其实有 | 扫描还没完。`src/main.ts` 会等它完 |
| 网上的图片、脚本载入不了，没有 `localStorage` | 插件里没有这些。文件放进插件里，要存的东西用 `sk.store` |
