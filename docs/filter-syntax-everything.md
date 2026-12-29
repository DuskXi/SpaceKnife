# SpaceKnife 过滤语法之二：兼容 Everything 搜索语法（SKE 1）

过滤框有两种可以切换的语法：[filter-syntax.md](filter-syntax.md) 里的 SKF（界面上叫「SpaceSniffer 式」），和本文的 SKE（「Everything 式」）。本文是 SKE 的规范。

- 解析器：`crates/sk-protocol/src/everything_syntax/`（`words` 词表，`dates` 日期，`normal` 规范化，`spell` 规范拼写）。
- 两种语法都编译成同一棵**条件树**（`crates/sk-protocol/src/filter_expr.rs`），由同一个引擎求值（`crates/sk-core/src/filter/`）。
- 底本是 Everything 1.4.1 自带的语法帮助，另外接受 1.5 官方文档里的新名字。拿不准的地方用 Everything 1.4.1 实测（第 10 节）。

## 1. 速览

| 写法 | 找出 |
|---|---|
| `report` | 名字里带 report 的文件，以及名字里带 report 的文件夹里的一切 |
| `*.mp4\|*.mkv`、`ext:mp4;mkv` | mp4 和 mkv |
| `video: size:>1gb dm:<2024` | 大于 1 GB、2024 年以前改过的视频 |
| `node_modules` | 所有 node_modules 文件夹的内容 |
| `node_modules !*.js` | 其中不是 js 的文件 |
| `folder:node_modules size:>1gb` | 大于 1 GB 的 node_modules 文件夹，整个算上 |
| `file:readme` | 自己的名字里带 readme 的文件 |
| `C:\Users\lenny\Downloads\ !ext:zip;7z` | 下载文件夹里除了压缩包以外的文件 |
| `dm:lastweek`、`dm:last3days`、`dm:2024-05` | 上周、最近 3 天、2024 年 5 月改过的 |
| `empty:` | 空文件夹 |
| `regex:"^IMG_\d+"` | 名字符合正则 |

## 2. 选中的是文件

一个式子选出一批**文件**（文件夹以外的项）。空格、`|`、`!` 是文件集合的交、并、补，所以 `!式子` 选中的正好是 `式子` 没选中的文件。

每个条件怎么判断一个文件：

- **文字条件**（名称、路径、正则）：文件自己符合，**或者它所在的某一级文件夹符合**（从扫描根往下的每一级）。扫描根按自己的名字参与，比如扫描 `D:\Photos` 时是 `Photos`，和 SKF 的 `\掩码` 一致。
- **大小、日期、属性、扩展名、类别**：只看文件自己。颜色标签从文件夹继承。

### 2.1 `file:` 和 `folder:`

它们说的是**同一组**条件。一组是用空格并列、在同一对 `< >` 里（或都不在括号里）的条件；`|` 的每一边、`!` 后面的条件，各自是一组。

- 组里有 `folder:`：这一组说的都是文件夹。找出同时满足它们的文件夹，里面的内容（不论第几级）全部选中。这时文字条件只看文件夹自己的名字，`size:` 是里面的合计，日期和属性是文件夹自己的。
- 组里有 `file:`：文字条件只看文件自己的名字。
- `empty:`、`child:`、`childcount:`、`childfilecount:`、`childfoldercount:` 和 `attrib:d` 只有文件夹能满足，等于带了 `folder:`。
- 单独的 `file:`、`folder:` 只划范围，不算条件：`folder:temp` 和 `folder: temp` 相同，`!folder:` 就是 `file:`。
- 一组里既有 `file:` 又有 `folder:`，或者在说文件夹的组里写 `ext:`、`class:`，不可能成立，报 `bad_combination`。

括号限定范围：

| 写法 | 含义 |
|---|---|
| `folder:temp size:>1gb` | 大于 1 GB 的 temp 文件夹 |
| `<folder:temp> size:>1gb` | temp 文件夹里大于 1 GB 的文件 |

### 2.2 命中的文件夹

**命中的文件夹**是因为名字、路径或 `folder:` 组而匹配、并且里面有选中的文件的文件夹。`folder:` 组单独成立时（它就是整个式子，或者是最外层 `|` 的一边），没有文件的文件夹也算，所以 `empty:` 有结果。被取反的条件不产生命中的文件夹。

- 树图：标题加粗，里面选中的文件正常显示。
- 结果列表：里面的文件（包括符号链接）全部选中时，这个文件夹列成一行，里面的文件和命中的空文件夹不再单独列；嵌套时只列最外层。各行相加等于合计。
- 统计：另外给出命中的文件夹数。文件数和大小只数文件，硬链接的重复项不重复计大小。

## 3. 文法

### 3.1 字符与位置

输入是任意 Unicode 字符串。空白指 Unicode 空白字符。协议里的位置都以 UTF-16 码元计，和 SKF 相同。

### 3.2 EBNF

```ebnf
expression = list ;
list       = ws , { alternatives , ws } ;                       (* 并且 *)
alternatives = operand , { ws , "|" , ws , operand } ;           (* 或者，比空格结合得紧 *)
operand    = { "!" , ws } , ( group | term ) ;
group      = "<" , list , ">" ;
term       = { prefix } , ( group | operand | value ) | mark | macro | "empty:" ;
prefix     = ( mark | modifier | function ) ;                    (* 名字 + ":"，见第 4、5 节 *)
value      = 由所在的函数决定：文字、列表、数字、日期 ;
```

- 名字由字母、数字、连字符组成，以字母开头，至少两个字符，后面紧跟 `:`。不区分大小写，连字符可有可无（`date-modified:` = `datemodified:`）。引号里的不是名字。单个字母加 `:` 是盘符。
- 词到空白、`|`、`<`、`>` 为止，引号里的不算。词中间的 `!` 是普通字符。
- `<` 紧跟在数字、大小、日期函数的 `:` 后面时是「小于」，其他地方是分组。
- 修饰和函数可以放在分组前面，作用到组里的每个条件：`case:<Foo Bar>`、`child:<a|b>`。
- 宏和 `empty:` 后面直接跟文字，是「并且」：`audio:live` = `<audio: live>`。

### 3.3 字面字符

- 引号里的空格和运算符都是普通字符；引号可以出现在词中间。`*`、`?`、`\` 在引号里仍有作用。
- 引号外可以用实体：`&quot:` `"`，`&apos:` `'`，`&amp:` `&`，`&lt:` `<`，`&gt:` `>`，`&vert:` `|`，`&excl:` `!`，`&sp:` 空格，`&ast:` `*`，`&quest:` `?`，`&#n:`（十进制），`&#xn:`（十六进制）。1.4 的写法也行：`quot:` `apos:` `amp:` `lt:` `gt:` `#n:` `#xn:`。实体写出来的字符没有特殊含义，所以任何文件名都能按字面写出来。

## 4. 文字

| 写法 | 含义 |
|---|---|
| `foo` | 名称包含 foo |
| `*.jpg`、`foo*`、`?.txt` | 有通配符时匹配整个名称。`?` 是一个字符，`*` 是任意个 |
| `a\b`、`C:\Users\lenny\`、`d:` | 有 `\`、`/` 或以盘符开头时匹配完整路径：包含这一段 |
| `photos\*.jpg` | 路径里有通配符时，从任意一级文件夹的开头匹配到路径末尾 |

- 路径里 `*` 和 `?` 不跨过分隔符，`**` 跨过。`photos\*.jpg` 是直接放在 photos 里的 jpg，`photos\**.jpg` 连子文件夹里的也算。
- `\` 和 `/` 都是分隔符，各平台规则相同。Linux 文件名里真有反斜杠时写 `&#92:`。
- 完整路径从盘符或 `/` 算起，扫描根以上的部分也在内，所以可以粘贴完整路径。
- 不区分大小写，规则和 SKF 3.1 相同；区分音标。

修饰：

| 写法 | 含义 |
|---|---|
| `case:` / `nocase:` | 区分 / 不区分大小写。有几个时，离文字最近的算数 |
| `path:` / `nopath:` | 匹配完整路径 / 只匹配名称。文字里有分隔符时总是匹配路径 |
| `wholefilename:` `wfn:` `exact:` `whole:` | 匹配整个名称或路径 |
| `startwith:` `endwith:` | 以……开头、结尾 |
| `wholeword:` `whole-words:` `ww:` | 前后不紧挨字母、数字、下划线。不能带通配符 |
| `nowildcards:` | `*` `?` 是普通字符 |
| `regex:` | 正则，见 4.1 |
| `file:` `files:` `nofolders:`、`folder:` `folders:` `nofiles:` | 见 2.1 |
| `wildcards:` `ascii:` `noascii:` `utf8:` `diacritics:` | 接受，没有作用 |

### 4.1 正则

- 整个用引号包起来时，引号里的就是正则：`regex:"a b|c"`。不用引号时到空格为止，其中的 `|` `<` `>` 都属于正则，只有结尾用来闭合分组的 `>` 不算：`<regex:^foo>`。
- 匹配名称里的任意一段，默认不区分大小写。写了 `path:`，或者正则里有 `/` 或 `\\` 时，匹配完整路径（分隔符是系统的：Windows 上写 `\\`，其他系统写 `/`）。
- 语法是 Rust `regex` 的，耗时和文字长度成正比。不支持环视和反向引用，写了报 `bad_regex`，并指出位置。

## 5. 函数

| 写法 | 含义 |
|---|---|
| `ext:jpg;png` | 扩展名是其中之一。开头的 `.`、`*.` 忽略，可以用通配符，`ext:tar.gz` 也行。等于 `file:<*.jpg\|*.png>`。`ext:` 后面为空表示没有扩展名 |
| `size:` | 文件长度；`folder:` 组里是合计 |
| `size-on-disk:` | 占用大小 |
| `dm:` `datemodified:`，`dc:` `datecreated:`，`da:` `dateaccessed:` | 修改、创建、访问日期 |
| `attrib:` `attributes:` `attribute:` `attr:` | 属性字母，全部具备才算（5.3） |
| `parent:` `infolder:` `nosubfolders:` | 直接位于这个文件夹里，要写完整路径 |
| `ancestor:` | 位于这个文件夹里，包括子文件夹，要写完整路径。写扫描根以上的文件夹也行，这时整个扫描根都在里面 |
| `len:` | 名称长度（UTF-16 码元） |
| `depth:` `parents:` `parent-count:` | 上级文件夹的个数，盘符或 `/` 算一个：`C:\a.txt` 是 1 |
| `empty:` | 空文件夹 |
| `child:文字` | 直接含有名称匹配的项的文件夹；文字的写法同第 4 节，不能是路径 |
| `childcount:` `childfilecount:` `childfoldercount:` | 直接子项、文件、文件夹的个数。没列出来的文件夹（无权访问、还没扫到、挂载点）不满足 |
| `audio:` `zip:` `doc:` `exe:` `pic:` `image:` `video:` | Everything 1.4.1 默认的扩展名表（`words.rs`） |
| `class:视频;音频` | SpaceKnife 的文件类别，名称、别名、id 都行，下级也行（`class:code/rust`）；有空格时加引号。规则见 SKF 3.7 |
| `tag:red;blue`、`tag:all` | SpaceKnife 的颜色标签，颜色可以缩写 |

列表用 `;` 分隔，表示「或者」：`ext:`、`class:`、`tag:`、数字和日期函数都可以。

### 5.1 数字和大小

| 写法 | 含义 |
|---|---|
| `>` `>=` `<` `<=` | 精确比较 |
| `=`（`==`） | 正好等于 |
| `!`、`!=` | 不是（后面同 `size:1gb`、`size:=1gb`） |
| `size:1gb` | 以写出的最后一位为准：1 GB 到不足 2 GB；`size:1.5gb` 是 1.5 到不足 1.6 GB |
| `size:1mb..10mb`、`size:1mb-10mb`、`size:1mb..`、`size:..10mb` | 区间，包括两端 |

- 单位是 `b kb mb gb tb pb`（以及 `kib` 等），1 KB = 1024 B；不写单位是字节。其他函数的数字没有单位和小数。
- 大小的词：`empty`（0）、`tiny`（≤ 10 KB）、`small`（≤ 100 KB）、`medium`（≤ 1 MB）、`large`（≤ 16 MB）、`huge`（≤ 128 MB）、`gigantic`（更大），互不重叠。和运算符一起用时按整段算：`size:>large` 是大于 16 MB。
- 上限 2⁶² 字节，超出报 `out_of_range`。

### 5.2 日期

按本机时区的日历算。写到哪一级就是那一整段：`dm:2024` 是 2024 年内。

| 写法 | 含义 |
|---|---|
| `2024`、`2024-05`、`2024-05-01`、`2024-05-01T10`、`…T10:30`、`…T10:30:59` | 年、月、日、时、分、秒 |
| `2024/5/1`、`20240501`、`20240501T1030`、`202405`、`05/2024` | 同上 |
| `today` `yesterday` `tomorrow` | |
| `thisweek` `lastweek` `nextweek`，`…month`、`…year` | 日历上的周、月、年；一周从星期一开始。`current` = `this`，`past` `prev` = `last`，`coming` = `next` |
| `last2weeks`、`last10mins` | 从现在往回算那么久，到现在以后都算（和 SKF 的 `m<14d` 一致）。月和年按日历算，周、日、时、分、秒是固定长度 |
| `next3days` | 从现在往后那么久 |
| `january`…`december`、`monday`…`sunday`，或前三个字母 | 最近的那个月、那一天，不在今天以后 |
| `unknown` | 没有记录这个日期 |

- `>` 在这一段之后，`>=` 从这一段开始起，`<` 在这一段之前，`<=` 到这一段结束为止。`a..b` 从 a 的开始到 b 的结束，可以省一边；`2023-2024` 是两年。
- 日期未知的文件不满足任何日期条件，只满足 `unknown`。`!dm:2024` 是补集，包括日期未知的文件。
- `03/04/2024` 看不出是哪天，报 `ambiguous_date` 并列出两种 `YYYY-MM-DD` 写法。`2days` 和 `<` `>` 连用时看不出是更新还是更旧，报 `bad_date` 并提示 `last2days`。
- 含有 `today`、`last…` 这类词的式子会随时间推移重新求值。

### 5.3 属性字母

`A` 归档、`C` 压缩、`E` 加密、`H` 隐藏、`I` 不索引内容、`O` 脱机、`P` 稀疏、`R` 只读、`S` 系统、`T` 临时、`L` 重解析点（符号链接、联接、云盘占位）、`N` 前面十种都没有、`D` 文件夹（等于 `folder:`）。

当前平台不记录的属性和日期照常解析，另给 `unsupported` 警告，规则同 SKF 第 10 节。

## 6. 诊断和没写完的条件

和 SKF 一样：每个错误带错误码、位置和可用的写法；含错误的式子不生效，画面保持上一次有效的结果。光标所在的条件只是没写完时不报错，也不参与求值，给出 `pending`；没闭合的 `<` 在光标还在里面时按已闭合处理；分组里还什么都没有，或者只有没写完的条件时，这个分组也算没写完：打到 `foo !<` 时结果仍是 `foo` 的。

除了 SKF 已有的错误码，还有：

| 错误码 | 例 | 含义 |
|---|---|---|
| `unknown_function` | `foo:bar`、`:class:x` | 不认得的名字，给出最接近的；真要找冒号就用引号 |
| `unsupported_function` | `dupe:`、`content:abc` | Everything 有，SpaceKnife 没有记录这项信息（第 8 节） |
| `unclosed_group`、`unmatched_close` | `<a b`、`a>` | 括号不成对 |
| `bad_regex` | `regex:"a(b"` | 正则有错 |
| `bad_date`、`ambiguous_date` | `dm:2024-13`、`dm:03/04/2024` | 见 5.2 |
| `need_full_path` | `parent:foo` | 要写完整路径 |
| `bad_combination` | `file: folder:a`、`regex:wfn:a` | 不能放在一起 |
| `empty_range` | `size:2mb..1mb`、`dm:>last2weeks` | 不可能有结果 |
| `too_complex` | | 嵌套超过 64 层（括号，以及接在前缀后面的条件，如 `zip:zip:a`），或者要逐个比对名字和路径的条件超过 128 个（文字、`parent:`、`ancestor:`，以及 `ext:` 里带通配符或区分大小写的） |
| `other_syntax`（警告） | `*.mp4;*.mkv` | 引号外的 `;` 在这里是普通字符，「或者」写 `\|` |

补全：条件开头给常用的开头，打了两个字母以上给以它开头的名字；`size:` 后面给单位和大小的词，日期函数后面给日期的词，`class:`、`tag:`、`attrib:` 后面给可用的值。

## 7. 五条性质和规范形式

性质的定义同 SKF 第 0 节。

- **全覆盖**：任何字符串都得到条件树或带位置的诊断，解析不崩溃。
- **无歧义**：每个位置只有一种读法；读法不唯一的日期报错，不猜。
- **规范唯一、幂等**：规范文本由规范化条件树唯一决定，再规范化一次不变。
- **完整**：每棵规范化条件树都写得出来；扫描记录的每种信息都有写法；任何文件名都能按字面写。

规范化依次做：

1. 宏、别名、`!=` 之类展开成基本条件，修饰分到每个条件上。`foo` 和 `*foo*`、`startwith:foo` 和 `foo*`、`ext:jpg` 和 `file:*.jpg` 是同一个条件。
2. 按 2.1 定下 `file:`、`folder:` 管哪些条件：`folder:` 组成为一个条件，`file:` 组里的文字记为「只看自己」。`folder:<a|b>` 分成 `folder:a|folder:b`。
3. 「非」推到基本条件上，数字和大小的「非」写成相反的区间；双重否定消去；嵌套的同种运算摊平、去重。
4. 「并且」里同一个数字的区间取交集，能比较先后的日期界取更严的一个。
5. 恒成立的条件（`*`、`size:>=0`）在「并且」里去掉，「或者」里有它则整个恒成立。恒成立的式子规范形式为空，等于不过滤；恒不成立的写作 `!*`。

固定的日期按日历字段保存，换时区不变；`today` 这类保留原词。不做需要推理的化简：`a|<a b>` 不化成 `a`。

规范文本：

- 「并且」用一个空格，「或者」用不带空格的 `|`。`< >` 只出现在「或者」里面的「并且」，以及和别的条件并列、需要限定范围的 `file:`、`folder:` 组。同级的条件按文本排序；同一个数字或日期的下界、上界挨在一起。
- 同级的 `ext:`、`class:`、`tag:` 合成一个列表，`attrib:` 合成一串字母；扩展名正好是一个宏时写宏。
- 名字用 `size:` `size-on-disk:` `dm:` `dc:` `da:` `attrib:` `parent:` `ancestor:` `len:` `depth:` `empty:` `child:` `childcount:` `childfilecount:` `childfoldercount:` `wfn:` `ww:` `case:` `path:` `regex:`。数字的单位和取整同 SKF 6.2；日期取能说清的最大一段。
- 文字含空格或运算符时整个加引号；`"`、字面的 `*` `?` `\` 写成实体。路径用 `\`。正则一律加引号。

| 输入 | 规范形式 |
|---|---|
| `c \| <b   a>` | `<a b>\|c` |
| `!<a b>` | `!a\|!b` |
| `startwith:FOO \| <size:>1MB ext:.PNG>` | `<ext:png size:>1mb>\|foo*` |
| `folder:foo size:>1gb` | `folder: foo size:>1gb` |
| `size:1kb` | `size:>=1kb size:<2kb` |
| `dm:>=2024 dm:<2025` | `dm:2024` |
| `dm:last14days` | `dm:last2weeks` |

条件块：规范化条件树最外层的「并且」每个成员一块（`FilterParse.chips`），写明类别、是不是排除、各个值和它们之间是「或」还是「且」。

## 8. 不支持的函数

全部报 `unsupported_function`。名单在 `words.rs`。

| 类 | 名字 |
|---|---|
| 查重 | `dupe:` `namepartdupe:` `sizedupe:` `attribdupe:` `dmdupe:` `dcdupe:` `dadupe:` `distinct:` `unique:` |
| 文件内容 | `content:` `ansicontent:` `utf8content:` `utf16content:` `utf16becontent:` `crc32:` `md5:` `sha1:` `sha256:` |
| 媒体信息 | `album:` `artist:` `genre:` `title:` `track:` `comment:` `year:` `length:` `width:` `height:` `dimensions:` `orientation:` `bitdepth:` |
| 运行记录、索引 | `runcount:` `daterun:` `dr:` `recentchange:` `rc:` `filelist:` `filelistfilename:` `fsi:` `frn:` |
| 其他 | `type:`（用 `class:`）、`shell:`、`root:`、`count:`、`nodiacritics:`、`sort:`、`prefix:` `suffix:` `stem:` `location:` `sibling:` `descendant:` |

1.5 里 `tag:` 指媒体文件的标记，这里是颜色标签。

## 9. 和 Everything 的差异

「1.4」指 1.4.1 实测。

| 编号 | SpaceKnife | Everything | 理由 |
|---|---|---|---|
| V1 | 文字条件也看所在的文件夹，所以 `photos beach` 找得到 `photos\beach.jpg` | 只看这一项自己的名字，除非打开「匹配路径」 | 这里看的是空间：找到一个文件夹，就是找到它里面的东西 |
| V2 | 不写 `folder:` 时，大小、日期、属性只看文件 | 日期、属性也列出文件夹 | 文件夹的日期说明不了里面的内容 |
| V3 | `!folder:foo` 是「不在名为 foo 的文件夹里」 | 是「不是名为 foo 的文件夹」，所有文件都算 | `!` 总是补集 |
| V4 | 写错的报错：`foo\|`、`<foo`、`foo>`、`foo:bar`、`size:abc`、`attrib:z` 等 | 1.4 悄悄给出全部、没有或别的结果 | 让用户马上知道 |
| V5 | `03/04/2024` 报错；`05/2024` 总是 2024 年 5 月 | 按系统区域设置理解 | 同一个式子在每台电脑上意思相同 |
| V6 | `monday`、`december` 是最近的，不在今天以后 | 1.4：本周的那一天、今年的那个月，可能还没到 | 文件极少有以后的日期 |
| V7 | 区分音标：`cafe` 找不到 `café` | 默认不区分 | 名称索引不做音标折叠 |
| V8 | 正则不支持环视、反向引用 | PCRE 支持 | 保证耗时有上限 |
| V9 | `/` 也是分隔符 | 默认不是 | 三个平台同一套规则 |
| V10 | 带通配符的路径从任意一级文件夹开始：`photos\*.jpg` | 1.4：匹配整条路径，要写 `*\photos\*.jpg` | 前者在 1.4 里永远没有结果 |
| V11 | `size:>1kb`、`<`、`=`、区间都精确比较 | 1.4 按单位向上取整：`size:<1kb` 只有 0 字节，`size:1.5kb` 是 1 到 2 KB | 运算符应当名副其实 |
| V12 | `! foo` 是 `!foo`；`startwith:fo*` 里的 `*` 是通配符；`last1week` 有效 | 1.4：没有结果 | 明显的意思 |

1.4 和 1.5 不同时采用的一方：

| 写法 | 1.4 | 1.5 | 采用 |
|---|---|---|---|
| `size:1kb` | 1 字节到 1 KB | 1024 到 2047 | 1.5 |
| 路径里的 `*` | 跨过 `\` | 不跨，`**` 跨 | 1.5 |
| `ext:.jpg` `ext:*.jpg` `ext:jp?` | 没有结果 | 忽略开头的点；通配符有效 | 1.5 |
| `regex:` 里的 `\|` | 切开 | 属于正则 | 1.5 |
| 数字、日期的 `;` 列表 | 只取第一个 | 「或者」 | 1.5 |
| `attrib:P` | 稀疏 | 固定在本机 | 1.4（没有记录固定） |
| `wildcards:` | 启用 `*` `?` | 另加 `[a-z]` 等写法 | 1.4 |
| `202405` | 年月 | 六位数字是 `YYMMDD` | 1.4 |

## 10. 测试

| 测试 | 内容 |
|---|---|
| `crates/sk-protocol/tests/everything_syntax.rs` | 规范形式示例和等价写法、每个错误码的位置、没写完的条件、补全、条件块；随机字符串、随机式子、随机的路径和通配符写法上的全覆盖、规范唯一、幂等、完整；嵌套和条件个数的上限；次序、重复、括号、双重否定、德摩根律不影响规范形式；随机文件名按字面写出再读回 |
| `crates/sk-core/tests/filter_everything.rs` | 引擎和独立的逐项参考求值器在随机树上对拍，包括命中的文件夹；`!q` 与 `q` 互补；小树上的文件夹用例；Everything 实测回放 |
| `crates/sk-core/tests/filter_engine.rs`、`filter_compat.rs` | SKF 经条件树求值，结果不变 |

实测数据在 `crates/sk-core/tests/data/everything_filter_oracle.json`：339 个搜索在 173 项的测试文件夹上的结果，由 `tools/everything_oracle.py` 录制。它复制一份 Everything，用单独的实例和配置，在不显示的桌面上只索引测试文件夹，经 127.0.0.1 的 HTTP 取回结果。回放把条件树按「列出的项」读（文字只看自己，`folder:` 说的是这一项），每条要么一致，要么在测试的差异表里（对应第 9 节）；差异表里的条目如果变得一致了，测试也会失败。
