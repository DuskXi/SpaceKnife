---
title: Filters (Everything style)
description: The filter box's second syntax, compatible with the search syntax of Everything. How to switch, how folders match, and how to write names, paths, sizes, dates, functions and regular expressions, with many examples.
---

The filter box reads two syntaxes, and you can switch at any time. The [SpaceSniffer style](../filtering/) separates conditions with `;`. The **Everything style** on this page is compatible with the search syntax of Everything: a space means "and", `|` means "or", and a word finds every name that contains it.

```text
video: size:>1gb dm:<2024
```

That finds videos larger than 1 GB, last modified before 2024.

## Switching

Click the funnel at the left of the filter box and pick a syntax, or press <kbd>Ctrl</kbd>+<kbd>K</kbd> and run "Switch filter syntax". In the Everything style the funnel carries a small E.

- Every view keeps its own. Switching brings back what you wrote in that syntax. If you wrote nothing there yet, the text in the box goes along.
- Your last choice is the default for new views and for the command palette: the setting General › Filter › Filter syntax. Filters already written in other views stay as they are.

## Quick reference

| Written as | Finds |
|---|---|
| `report` | Files with report in their name, and everything in folders with report in their name |
| `"annual report"` | Names that contain `annual report`, space included |
| `*.iso` | Names that end in `.iso` |
| `ext:mp4;mkv` | Files with the extension mp4 or mkv |
| `size:>1gb`, `size:100mb..1gb` | Longer than 1 GB; from 100 MB to 1 GB |
| `dm:lastweek`, `dm:last3days`, `dm:2024-05` | Modified last week, in the last 3 days, in May 2024 |
| `node_modules` | Everything in all `node_modules` folders |
| `folder:node_modules size:>1gb` | `node_modules` folders larger than 1 GB |
| `!*.log` | Every file except `.log` files |
| `C:\Users\lenny\Downloads\` | Everything in that folder |
| `empty:` | Empty folders |

## Combining conditions

| Written as | Means |
|---|---|
| space | And |
| `\|` | Or. It binds tighter than a space: `report ext:pdf\|ext:docx` is "report, and pdf or docx" |
| `!` | Not, before a condition or a group |
| `< >` | A group: `<report ext:pdf>\|<photo ext:jpg>` |
| `" "` | Spaces and signs inside are ordinary characters |

`!x` selects exactly the files `x` does not.

## How folders match

SpaceKnife is about space, so when a word matches a folder, everything in the folder counts. Every condition is a question about a file:

- **Text** (names, paths, regular expressions) holds when the file's own name matches, or the name of any folder it is in. `photos beach` finds `beach.jpg` in the folder `photos`.
- **Size, dates, attributes, extension and class** are the file's own. `node_modules dm:<2024` finds files in `node_modules` that were last modified before 2024.

Two words change that for the conditions beside them (separated by spaces, in the same `< >`):

- `folder:` makes them all about a folder. `folder:temp size:>1gb` finds temp folders larger than 1 GB, with everything in them. `<folder:temp> size:>1gb` finds files larger than 1 GB in temp folders.
- `file:` looks at the file's own name only. `file:report` leaves out the other files in a folder called `reports`.

Matching folders have a bold title. When every file in one matches, the Matches panel lists the folder as one row instead of its files.

:::tip[Empty folders]
The folders `empty:` finds have no size, so the picture can't show them. They are in the Matches panel.
:::

## Names and paths

- Without wildcards a word is found anywhere in a name. With `*` or `?` the whole name must match: `IMG_*`, `"report 20??.pdf"`.
- Case doesn't matter, unless you write `case:Report`.
- With a `\` or `/` in it, or a drive in front, a text is compared with the full path: `Downloads\`, `d:`, `C:\Users\lenny\`. Quote a path with spaces: `"C:\Program Files\"`.
- In a path, `*` stays within one folder and `**` doesn't: `photos\*.jpg` finds jpg files directly in photos, `photos\**.jpg` also those in its subfolders.

| Written as | Means |
|---|---|
| `case:` | Case-sensitive |
| `path:` | The full path |
| `wfn:`, `exact:` | The whole name |
| `ww:`, `wholeword:` | A whole word |
| `startwith:`, `endwith:` | Starts, ends with the text |
| `nowildcards:` | `*` and `?` are ordinary characters |
| `regex:` | A regular expression, such as `regex:"^IMG_\d{4}"`. Quotes are the safe way to write one |

They go before a condition or a group: `case:<Report Draft>`.

## Size

`size:` compares the length of a file, `size-on-disk:` the space it takes (which is what `>1gb` compares in the SpaceSniffer style).

- `size:>1gb`, `>=`, `<`, `<=` and `=` compare exactly. 1 KB is 1024 bytes.
- `size:1gb` is from 1 GB up to 2 GB; `size:=1gb` is exactly 1 GB.
- Ranges: `size:100mb..1gb`.
- Words: `empty`, `tiny` (≤ 10 KB), `small` (≤ 100 KB), `medium` (≤ 1 MB), `large` (≤ 16 MB), `huge` (≤ 128 MB), `gigantic` (larger).

## Dates

`dm:` is the date modified, `dc:` created, `da:` accessed. A date stands for the whole year, month or day you wrote.

| Written as | Means |
|---|---|
| `dm:2024`, `dm:2024-05`, `dm:2024-05-01` | That year, month or day |
| `dm:>2024`, `dm:<2024-05` | After 2024, before May 2024 |
| `dm:2023..2024-06` | From the start of 2023 to the end of June 2024 |
| `today` `yesterday` | Today, yesterday |
| `thisweek` `lastweek`, `…month`, `…year` | This and last week, month, year. Weeks start on Monday |
| `last10mins`, `last3days`, `last2weeks` | That long ago until now |
| `dm:<last1year` | Not modified for more than a year |
| `monday`…, `january`… | The latest such day or month |
| `unknown` | The date is not recorded |

In `03/04/2024` day and month can't be told apart. It is an error that offers both dates as year-month-day.

## Other functions

| Written as | Finds |
|---|---|
| `ext:jpg;png` | One of these extensions; nothing after `ext:` means no extension |
| `audio:` `video:` `pic:` `doc:` `exe:` `zip:` | Common extensions, the same lists Everything comes with |
| `class:video;audio` | SpaceKnife's [file classes](../tags-classes/); quote a name with a space |
| `tag:red`, `tag:all` | SpaceKnife's color tags |
| `attrib:h` | Attributes: `A` archive, `C` compressed, `E` encrypted, `H` hidden, `I` not indexed, `O` offline, `P` sparse, `R` read-only, `S` system, `T` temporary, `L` reparse point, `D` folder. Several letters must all apply |
| `parent:C:\Temp` | Directly in this folder |
| `ancestor:C:\Temp` | In this folder, at any level |
| `empty:` | Empty folders |
| `child:*.sln` | Folders that directly hold such a file |
| `childcount:>1000` | Folders by how many items they directly hold; `childfilecount:` and `childfoldercount:` count files or folders only |
| `len:>100` | Length of the name |
| `depth:>10` | Number of folders above it |

Case doesn't matter in a function's name, and the long names work too, such as `datemodified:`.

## Worked examples

| Written as | Finds |
|---|---|
| `ext:iso;img size:>1gb` | Disk images over 1 GB |
| `node_modules dm:<last6months` | Contents of `node_modules` untouched for half a year |
| `!node_modules !.git\ size:>50mb` | Files over 50 MB outside `node_modules` and `.git` |
| `child:package.json size:>500mb` | Node projects over 500 MB, as a whole |
| `folder:cache size:>100mb` | Folders with cache in their name, over 100 MB |
| `<video:\|pic:> dm:2023` | Videos and pictures from 2023 |
| `!<video:\|audio:\|pic:> size:>500mb` | Large files that are not media |
| `file:regex:"\(\d+\)\.\w+$"` | Repeated downloads named like `file (1).pdf` |
| `Downloads\ dc:<last1year` | Files in Downloads from more than a year ago |
| `folder:len:>80` | Folders with very long names |

## What isn't supported, and mistakes

SpaceKnife records names, places, sizes, times and attributes. So `content:` (what is in a file), `dupe:` (duplicates), media details such as `artist:`, `runcount:` and the like are errors; they are never ignored silently. A mistake gets a wavy underline, and the picture keeps the last valid result.

- Outside quotes, `;` is an ordinary character in this syntax. `*.mp4;*.mkv` gets a hint to write `|`.
- To find a `;`, `!`, `&`, `#` or `:` in a name, use quotes: `"a;b.txt"`.
- Write a quote itself as `&quot:`, and a literal `*` or `?` as `&ast:` or `&quest:`.

## Elsewhere

- The [command palette](../command-palette/) reads a filter in the syntax the setting names. Every recent filter remembers its own.
- On the [command line](../command-line/), `filter "…"` is the SpaceSniffer style and `search "…"` the Everything style, whatever the setting.
- [AI assistants](../ai-assistants/) can search in both.

## Related

- [Filters](../filtering/): the SpaceSniffer style, reading the results, and the keys.
- [Tags & file classes](../tags-classes/)
