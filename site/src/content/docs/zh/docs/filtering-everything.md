---
title: 过滤（Everything 式）
description: 过滤框的第二种语法，兼容 Everything 的搜索语法：怎么切换，文件夹怎么匹配，名称、路径、大小、日期、函数和正则的写法，以及大量示例。
---

过滤框认得两种语法，随时可以切换。[SpaceSniffer 式](../filtering/)用 `;` 分隔条件；本页讲的 **Everything 式**兼容 Everything 的搜索语法：空格是「并且」，`|` 是「或者」，写一个词就是「名字里包含它」。

```text
video: size:>1gb dm:<2024
```

这条式子找出大于 1 GB、2024 年以前改过的视频。

## 切换

点过滤框左边的漏斗图标，选一种语法；按 <kbd>Ctrl</kbd>+<kbd>K</kbd> 执行「切换过滤语法」也行。用 Everything 式时，图标右下角有个 E。

- 每个视图各记各的。切换时会换到你在那种语法里写过的内容；没写过，就把现在的文字带过去。
- 最后一次的选择是新视图和命令面板的默认，也就是设置「常规 › 过滤 › 过滤框的语法」。别的视图里已经写好的过滤不受影响。

## 速览

| 写法 | 找出 |
|---|---|
| `report` | 名字里带 report 的文件，以及名字里带 report 的文件夹里的一切 |
| `"annual report"` | 名字里带 `annual report`（含空格） |
| `*.iso` | 名字以 `.iso` 结尾 |
| `ext:mp4;mkv` | 扩展名是 mp4 或 mkv |
| `size:>1gb`、`size:100mb..1gb` | 长度大于 1 GB；100 MB 到 1 GB 之间 |
| `dm:lastweek`、`dm:last3days`、`dm:2024-05` | 上周、最近 3 天、2024 年 5 月改过 |
| `node_modules` | 所有 `node_modules` 文件夹的内容 |
| `folder:node_modules size:>1gb` | 大于 1 GB 的 `node_modules` 文件夹 |
| `!*.log` | 除 `.log` 以外的所有文件 |
| `C:\Users\lenny\Downloads\` | 下载文件夹里的一切 |
| `empty:` | 空文件夹 |

## 组合条件

| 写法 | 含义 |
|---|---|
| 空格 | 并且 |
| `\|` | 或者。比空格结合得紧：`report ext:pdf\|ext:docx` 是「report，并且 pdf 或 docx」 |
| `!` | 非，写在条件或分组前面 |
| `< >` | 分组：`<report ext:pdf>\|<photo ext:jpg>` |
| `" "` | 里面的空格和符号都是普通字符 |

`!式子` 选中的正好是 `式子` 没选中的文件。

## 文件夹怎么匹配

这里看的是空间，所以一个词匹配到文件夹时，文件夹里的内容整个算上。每个条件判断的都是文件：

- **文字条件**（名称、路径、正则）：文件自己的名字符合，或者它所在的某一级文件夹的名字符合。`photos beach` 找得到 `photos` 文件夹里的 `beach.jpg`。
- **大小、日期、属性、扩展名、类别**：只看文件自己。`node_modules dm:<2024` 是 `node_modules` 里 2024 年以前改过的文件。

两个词改变这一点，它们管的是同一组条件（用空格并列、在同一对 `< >` 里）：

- `folder:`：这一组说的都是文件夹。`folder:temp size:>1gb` 是大于 1 GB 的 temp 文件夹，整个算上；`<folder:temp> size:>1gb` 是 temp 文件夹里大于 1 GB 的文件。
- `file:`：只看文件自己的名字。`file:report` 不包括 `reports` 文件夹里的其他文件。

匹配的文件夹标题加粗。里面的文件全部匹配时，「匹配结果」里只列这个文件夹一行，不逐个列文件。

:::tip[空文件夹]
`empty:` 找到的文件夹没有大小，图上看不见，只列在「匹配结果」里。
:::

## 名称和路径

- 不带通配符是「包含」，带 `*` 或 `?` 时匹配整个名称：`IMG_*`、`"report 20??.pdf"`。
- 不区分大小写；要区分就写 `case:Report`。
- 写了 `\` 或 `/`，或者以盘符开头，就匹配完整路径：`Downloads\`、`d:`、`C:\Users\lenny\`。路径里有空格时加引号：`"C:\Program Files\"`。
- 路径里的 `*` 只在一级文件夹之内，`**` 可以跨越：`photos\*.jpg` 是直接放在 photos 里的 jpg，`photos\**.jpg` 连子文件夹里的也算。

| 写法 | 含义 |
|---|---|
| `case:` | 区分大小写 |
| `path:` | 匹配完整路径 |
| `wfn:`、`exact:` | 整个名称 |
| `ww:`、`wholeword:` | 整个单词 |
| `startwith:`、`endwith:` | 以……开头、结尾 |
| `nowildcards:` | `*` `?` 当普通字符 |
| `regex:` | 正则表达式，例如 `regex:"^IMG_\d{4}"`。用引号包起来最稳妥 |

它们写在条件或分组前面：`case:<Report Draft>`。

## 大小

`size:` 比较文件长度，`size-on-disk:` 比较占用大小（SpaceSniffer 式的 `>1gb` 比的是占用）。

- `size:>1gb`、`>=`、`<`、`<=`、`=` 都是精确比较，1 KB = 1024 B。
- `size:1gb` 是 1 GB 到不足 2 GB；`size:=1gb` 是正好 1 GB。
- 区间：`size:100mb..1gb`。
- 词：`empty`、`tiny`（≤ 10 KB）、`small`（≤ 100 KB）、`medium`（≤ 1 MB）、`large`（≤ 16 MB）、`huge`（≤ 128 MB）、`gigantic`（更大）。

## 日期

`dm:` 是修改日期，`dc:` 创建，`da:` 访问。写到哪一级，就是那一整段。

| 写法 | 含义 |
|---|---|
| `dm:2024`、`dm:2024-05`、`dm:2024-05-01` | 那一年、那个月、那一天 |
| `dm:>2024`、`dm:<2024-05` | 2024 年之后、2024 年 5 月之前 |
| `dm:2023..2024-06` | 从 2023 年初到 2024 年 6 月底 |
| `today` `yesterday` | 今天、昨天 |
| `thisweek` `lastweek`，`…month`、`…year` | 本周、上周，月和年同样。一周从星期一开始 |
| `last10mins`、`last3days`、`last2weeks` | 最近这么久 |
| `dm:<last1year` | 一年多没改过 |
| `monday`…、`january`… | 最近的那一天、那个月 |
| `unknown` | 没有记录这个日期 |

`03/04/2024` 分不清哪个是月，会报错并给出两种 `年-月-日` 的写法。

## 其他函数

| 写法 | 含义 |
|---|---|
| `ext:jpg;png` | 扩展名是其中之一；`ext:` 后面为空是没有扩展名 |
| `audio:` `video:` `pic:` `doc:` `exe:` `zip:` | 常见的扩展名，和 Everything 自带的一样 |
| `class:视频;音频` | SpaceKnife 的[文件类别](../tags-classes/)，名字有空格时加引号 |
| `tag:red`、`tag:all` | SpaceKnife 的颜色标签 |
| `attrib:h` | 属性：`A` 归档、`C` 压缩、`E` 加密、`H` 隐藏、`I` 不索引、`O` 脱机、`P` 稀疏、`R` 只读、`S` 系统、`T` 临时、`L` 重解析点、`D` 文件夹。写几个就要全部具备 |
| `parent:C:\Temp` | 直接放在这个文件夹里 |
| `ancestor:C:\Temp` | 放在这个文件夹里，包括子文件夹 |
| `empty:` | 空文件夹 |
| `child:*.sln` | 直接含有这种文件的文件夹 |
| `childcount:>1000` | 按直接子项的个数找文件夹；`childfilecount:`、`childfoldercount:` 只数文件、文件夹 |
| `len:>100` | 名称长度 |
| `depth:>10` | 上级文件夹的个数 |

函数名不区分大小写，长写法也认得，比如 `datemodified:`。

## 示例

| 写法 | 找出 |
|---|---|
| `ext:iso;img size:>1gb` | 大于 1 GB 的镜像 |
| `node_modules dm:<last6months` | 半年没动过的 `node_modules` 内容 |
| `!node_modules !.git\ size:>50mb` | `node_modules` 和 `.git` 以外、大于 50 MB 的文件 |
| `child:package.json size:>500mb` | 大于 500 MB 的 Node 项目，整个算上 |
| `folder:cache size:>100mb` | 名字带 cache、大于 100 MB 的文件夹 |
| `<video:\|pic:> dm:2023` | 2023 年的视频和图片 |
| `!<video:\|audio:\|pic:> size:>500mb` | 不是媒体文件的大文件 |
| `file:regex:"\(\d+\)\.\w+$"` | 名字像 `文件 (1).pdf` 的重复下载 |
| `Downloads\ dc:<last1year` | 下载文件夹里一年多以前的文件 |
| `folder:len:>80` | 名字很长的文件夹 |

## 不支持的和写错的

SpaceKnife 只记录名称、位置、大小、时间和属性，所以 `content:`（文件内容）、`dupe:`（重复文件）、`artist:` 之类的媒体信息、`runcount:` 等会报错，不会悄悄忽略。写错的地方加波浪下划线，画面保持上一次有效的结果。

- 引号外的 `;` 在这种语法里是普通字符。写了 `*.mp4;*.mkv` 会提示改用 `|`。
- 要找名字里的 `;`、`!`、`&`、`#` 或 `:`，用引号：`"a;b.txt"`。
- 引号本身写作 `&quot:`，字面的 `*` 和 `?` 写作 `&ast:`、`&quest:`。

## 在别处使用

- [命令面板](../command-palette/)按设置里的语法读你输入的过滤；「最近」里的每一条记得自己是哪种。
- [命令行](../command-line/)：`filter "…"` 是 SpaceSniffer 式，`search "…"` 是 Everything 式，不受设置影响。
- [AI 助手](../ai-assistants/)的查找也两种都会。

## 相关页面

- [过滤](../filtering/)：SpaceSniffer 式的写法，以及怎么看匹配结果、有哪些按键。
- [标签与文件类别](../tags-classes/)
