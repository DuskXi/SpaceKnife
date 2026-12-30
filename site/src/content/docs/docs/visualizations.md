---
title: Visualizations
description: The treemap, the flame graph and the polar flame graph, how to switch between them, the four colorings, detail levels and what every special block means.
---

SpaceKnife can draw a scan three ways. All three show the same data and share the view's state: the same zoom, selection, filter and history. Size becomes area in the treemap, length in the flame graph and angle in the polar flame graph. Pick the one that answers your question best, and switch at any time with <kbd>V</kbd>.

## The three visualizations

All three start from the zoom root and draw what is inside it, level by level. They differ in how a block shows its size and its place in the folder tree:

| | Treemap | Flame graph | Polar flame graph |
|---|---|---|---|
| An item is | a rectangle | a bar | a sector of a ring |
| Its size is | the area | the length | the angle |
| A folder level is | a frame inside its parent's frame | a band | a ring |
| The zoom root is | the whole view | the root bar | the center disc |
| Good for | finding the biggest files | seeing how deep the space sits | each part's share of the whole |

The pictures show the same made-up 2 TB drive in each visualization, at detail level 5 with the details panel hidden, each in the coloring a new view starts with (**Classes** for the treemap, **Branch** for the flame graphs; see [Coloring](#coloring)).

### Treemap

![Treemap of a made-up 2 TB drive: Videos, Games, Backups, Photos, VMs and Dev as frames of nested blocks, the free space as a green striped block](../../../assets/visualizations/treemap-en.webp)

The treemap nests boxes inside boxes. The zoom root fills the whole view and is cut into one rectangle per item, with an area proportional to the space the item takes on disk. A folder's rectangle is a frame, and its contents are cut up inside it the same way, and so on down. So size on screen is the answer: the bigger the block, the more space it takes, however deep it sits.

- An open folder's frame has a title bar with its name and size.
- Files are solid blocks in their file class color (see [Coloring](#coloring)).
- By default larger blocks go to the top left of their folder. Turn off **Sort by size** in **Settings › Visualization** to order by name instead; positions then stay steadier while a scan runs.
- Deeper frames get a slightly lighter background so you can tell the levels apart. **Level contrast** and **Border contrast** in **Settings › Appearance** make the difference stronger or softer.
- A folder on the last [detail level](#detail-levels), or one too small to hold its contents, is drawn as a solid collapsed block that keeps its name and size. Zoom in to open it.
- Blocks big enough for text show their name, larger ones also their size. Long names end in "…". Hover a block that is too small for text to see what it is.

**Block proportions** (**Settings › Visualization**) makes treemap blocks taller or wider; 0 keeps them as square as possible. It only affects the treemap.

### Flame graph

![Flame graph of the same drive: the drive as the root bar at the bottom, above it one band per folder level, each bar as long as its size](../../../assets/visualizations/flame-en.webp)

The flame graph cuts the same tree into horizontal bands, one per level. The zoom root is the **root bar**, which spans the full width. Its children sit in the next band, each a bar with a length proportional to its size, and every bar carries its own children in the band after that, never wider than itself. Read a stack bar by bar to follow a path; compare the bars in one band to compare sizes on one level. The height of a stack is the depth of that branch: in the picture, Photos and VMs end after three bands, while Videos, Games and Backups reach the fifth, the detail level.

- By default the root bar is at the bottom and the levels grow upward. To flip it, set **Settings › Visualization › Flame graph direction** to **Root at top**. Open flame graphs change at once.
- The root bar shows the zoom root's name in bold, followed by its size.
- Bars are 20 to 48 px tall, scaled with **Font size**. The number of bands is the detail level or what fits in the view's height, whichever is smaller.
- Folders, open or collapsed, are solid bars, so you can read a deep path from the root bar outward in one line.

The flame graph is good for deep, narrow trees: a long chain of nested folders stays readable, and widths in one band are easy to compare.

### Polar flame graph

![Polar flame graph of the same drive: the drive's name and size in the center disc, one ring per folder level around it, each sector's angle its share of the size](../../../assets/visualizations/polar-en.webp)

The polar flame graph is the flame graph wrapped into a circle. The zoom root is the **center disc**, each ring around it is one folder level (level *k* is the *k*-th ring outward), and a sector's angle is its share of the size.

You can also read it as a special pie chart: stacked in layers, with no center area.

- The first ring is a pie chart of the zoom root: one slice per item, its angle the item's share.
- Each ring further out cuts every folder's slice again, into that folder's contents, inside the slice's angle. A file ends there; a folder goes on outward.
- The middle is not a slice. It stays free for the folder you are looking at: the center disc shows its name and size.

The full circle is the whole zoom root (with free and unknown space when they are shown), so equal angles are equal sizes on every ring, and the distance from the center is the depth. In the picture, Games runs outward through SteamLibrary, steamapps and common to the single games, and the free space is one sector of the first ring.

- Items start at 12 o'clock and run clockwise, largest first (with **Sort by size** on). Each sector's angle is proportional to its size, and a child sector stays inside its parent's angle.
- The center disc shows the zoom root's name and size. While you hover a sector, the disc shows that sector's name, its size and its share of the zoom root ("{pct} of total").
- Rings are at least 14 px wide, scaled with **Font size**. The number of rings is the detail level or what fits in the radius, whichever is smaller.
- Outer rings are longer, so they have room for smaller items: small folders deep down show up as thin spikes on the outside.
- Labels follow the sector's shape. A thick, narrow sector writes its name along the radius; the others write along the arc, with the size as a second line when it fits. Text is always upright.
- The hover card follows the pointer here, because a large sector can cover most of the disc.

### The root bar and the center disc

In both flame graphs the zoom root is drawn too, as the root bar or the center disc. It answers the mouse like this:

| Action | Result |
|---|---|
| Click | Clears the selection; the details panel shows the zoom root |
| Double-click | Goes up one level |
| Right-click | Opens the zoom root's context menu (without **Show only this (zoom in)**) |
| Hover | Shows the zoom root's hover card |
| <kbd>Shift</kbd>+<kbd>F10</kbd> with nothing selected | Opens the zoom root's context menu |

The treemap has no such element: its zoom root is the whole view.

## Switching

| How | What it does |
|---|---|
| Toolbar, **Visualization** group (icons, left of the level control) | Click a visualization |
| <kbd>V</kbd> | Next visualization, wrapping around |
| <kbd>Shift</kbd>+<kbd>V</kbd> | Previous visualization |
| Command palette, **Cycle visualization** | Same as <kbd>V</kbd>; its status line says which one is current |
| Command palette, type `visualization` | **Visualization: treemap**, **Visualization: flame graph**, **Visualization: polar flame graph** pick one directly |

What switching keeps and what it doesn't:

- **Kept**: the zoom root (also a zoom into a "small items" block), back and forward history, the selection, the filter and its dim or hide mode, the detail level and the free space, unknown space, Recycle Bin and Hide folders switches.
- **Changed**: the coloring becomes the one the target visualization last used (see [Coloring](#coloring)).
- **Closed**: the hover card and the context menu.
- **Not recorded in history**: <kbd>Backspace</kbd> never takes you back to the previous visualization.

The two pictures cross-fade for 200 ms; with **Reduce motion** on they swap at once. You can switch while a scan runs, while it is paused, on an opened snapshot and in a comparison. The scan itself is not affected.

A visualization this window can't show stays on the toolbar, disabled, and its tooltip says why. <kbd>V</kbd> skips it.

:::note[Narrow windows]
When the window is too narrow for the whole toolbar, the groups it has no room for move into the **More** menu (**…**) next to them. First the switch chips shrink to their swatch or icon, then the **Coloring** group and the chips move into the menu, and the **Visualization** group goes last. The keys work as always.
:::

Every tab and every split pane has its own visualization. New views start with **Settings › Appearance › Visualization › Default visualization for new views**.

:::tip[Two views of one scan]
Turn on split view and set one pane to the treemap and the other to the flame graph. The treemap shows where the big files are; the flame graph shows how deep they sit. See [Split view](../navigation/#split-view).
:::

## Coloring

The toolbar's **Coloring** group has four modes. <kbd>C</kbd> steps through them in this order: Classes → Flat → Time → Branch → Classes. Coloring changes colors only; the layout stays where it is.

| Mode | Toolbar | Command palette | Color shows |
|---|---|---|---|
| File classes | **Classes** | **Coloring: file classes** | The file class, found by the extension: Video, Pictures, Audio, Archives, Programs, Documents, Games, Code, Data, and Other for the rest; the files in games, projects and other recognised folders take the folder's class. Edit the classes in **Settings › File classes**. |
| Flat | **Flat** | **Coloring: flat** | Nothing: every file has the same neutral color, so only size and structure remain |
| Date modified | **Time** | **Coloring: date modified** | How long ago a file was last modified, in five bands: Under 1 day, 1 day – 1 week, 1 week – 1 month, 1 month – 1 year, Over 1 year. A file without a modification time counts as over 1 year. |
| Top-level branch | **Branch** | **Coloring: top-level branch** | Which top-level item a block belongs to |

The four **Coloring: …** commands only appear when you type in the palette; **Cycle coloring** (<kbd>C</kbd>) is always there.

Rest the pointer on **Classes**, **Flat**, **Time** or **Branch**, or move the keyboard focus to one, and the legend of that coloring opens below it: **Classes** lists the colors of what is in the picture and can be clicked (see [Class detail](#class-detail)), **Time** the five bands, **Flat** says that every file has one color and only the sizes compare, and **Branch** lists the top-level branches here, largest first (up to 8; the rest are counted). Move the pointer into the legend: what you point at there lights up in the picture (see [Point at a row, see it in the picture](../navigation/#point-at-a-row-see-it-in-the-picture)). The first legend opens after a short pause (about 350 ms; at once with the keyboard), moving on to another mode switches it at once, and <kbd>Esc</kbd> closes it. Right-click a mode to open the settings where its colors are set: **File classes** for **Classes**, **Appearance** for the others. The hover card also says what the color of the block under the pointer stands for (see [Hover cards](../navigation/#hover-cards)).

More about the modes:

- **Branch**: each item directly under the zoom root gets its own hue (there are eight), and everything below it keeps that hue, shading darker with depth. Merged blocks on the top level and the free and unknown space stay neutral gray. A new branch gets the hue used least on screen that also differs from its neighbors, and a branch keeps its hue while a scan reorders the blocks. The hues are handed out again when the zoom root changes.
- **Time** and **Classes** on merged blocks: a "small items" block takes the time band that holds most of its bytes, and the file class that holds at least half of its bytes (otherwise **Other**). When [Class detail](#class-detail) is medium or fine, it is the group or kind that holds at least half.
- **Folders**: in the treemap, open folder frames always use their level colors, and collapsed folders and "+N more" blocks use a neutral collapsed color (in **Branch** they take the branch hue). In the flame graphs, folder bars use four gray tones by depth, again except in **Branch**.

### Class detail

With the **Classes** coloring, three small squares follow the **Classes** button: one, four and nine cells. Click one, or drag, to choose how finely the colors tell files apart. <kbd>Shift</kbd>+<kbd>C</kbd> steps through them.

| Level | One color stands for |
|---|---|
| Coarse | A class: Video, Pictures, Code… |
| Medium (the default) | A group in a class: source code, build output, packages, archives, virtual disks… |
| Fine | A language or a format: Rust, Python, MP4, ZIP… |

- Changing the level only changes colors; no block moves. All views share it, and it is also in **Settings › Appearance › Class detail**.
- The colors in one class are shades of the same family. A picture has about a dozen: the largest groups get one of their own, the others stay in their class's color. A color once given stays for the rest of the scan, however you zoom.
- A folded folder that is 80% or more of one kind is tinted in its color. One with several kinds, but 80% or more of one class, is tinted in the color of the class. Anything more mixed is gray.

### Class colors

**Settings › Appearance › Class colors** decides how each class is colored. Every choice has a sample next to it, and a change shows at once:

| Choice | Look |
|---|---|
| Several colors per class (the default) | A class has several colors: tells its groups and languages apart best |
| One color per class | A class has one color, lighter and darker. A folder that is nearly all of one class has some of that color as its background, and small blocks in it go with it; small blocks elsewhere are gray. Easier to read with many levels |
| One color per class, teal programs | The same, with Programs moved from green to teal, further from Data, which is green too |

In the last two a small block only has the color of its class: point at it to see what it is. A class you gave a color of your own in **File classes** keeps it in all three.

**The legend**: rest the pointer on **Classes** and the legend lists how much each class in the picture takes and which groups or languages are in it. A filled swatch has a color of its own, an empty one shares it. Move the pointer into the legend and click a class to **look at it alone**: what is in it gets clearly different colors, everything else turns gray. Click it again or press <kbd>Esc</kbd> to see all classes. With the keyboard, press <kbd>↓</kbd> on **Classes** to go into the legend.

### Known places

SpaceKnife knows some folders: a Steam library, Docker's data, a Git repository, a browser's user data and others. They are marked in the picture and say what they are. In the breadcrumb, the details panel, the hover card and the results, the parts of a path that belong to one are bracketed (not those of your own projects).

- Knowing takes evidence, such as install records in the folder. A folder that is only named like one has no mark; in paths it has a gray dashed bracket and says "Named like …". The hover card and the details panel say what it was known by.
- **Settings › Appearance › Mark style** decides what the mark looks like: a **short bar** in front of the name (the default), a **light** along the edge, from cyan to pink, or the **words only**.
- A picture marks at most eight of them, the largest first. What they are is written after the size where it fits; a very large one without the room has only the mark: point at it and read the hover card.
- A folder that is mostly several of one kind gets one mark for all of them. Your own projects are not marked one by one: a folder with several of them says "Where projects are kept". Places that aren't marked are still named in the hover card and the details panel.
- It only says what the folder is, **not that it can be deleted**. For that see [Free up space](../cleanup/).
- To do without, turn off **Settings › Appearance › Point out known places**.

Each visualization remembers its own coloring in each view. The treemap starts with **Classes**, the flame graph and the polar flame graph with **Branch**. Switch a treemap to **Time**, move to the flame graph and back, and the treemap is still on **Time**. The defaults for new views are in **Settings › Appearance**: **Default treemap coloring** and **Default coloring for flame graphs and polar flame graphs**.

## Detail levels

The detail level says how many levels below the zoom root are drawn. At level *N* the folders of levels 1 to *N* − 1 are open and the folders on level *N* are collapsed; nothing deeper is drawn.

| Keys | Toolbar | Command palette |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>=</kbd> (or <kbd>Ctrl</kbd>+<kbd>+</kbd>) | **+** on the **Level** control | **Raise detail level** |
| <kbd>Ctrl</kbd>+<kbd>-</kbd> | **−** on the **Level** control | **Lower detail level** |

- The range is 1 to 15. New views start at **Settings › Visualization › Initial detail level** (5 by default).
- Changing the level only redraws: the zoom root and the selection stay.
- Each view has its own level.
- The flame graphs can only draw as many bands or rings as fit. When that is fewer than you asked for, the level control adds "Levels that fit: *n*". Make the window taller, or zoom in, to see more.

:::tip
On a whole drive a high level makes a busy picture. Keep the level moderate and zoom into the part you care about instead: the level counts from the zoom root, so every zoom shows that many levels again.
:::

## Small items and "+N more"

A block smaller than **Settings › Visualization › Minimum block size** (3 to 20 px, 10 by default) is not drawn on its own. In the treemap "smaller" means area; in the flame graph it means length along the band, and in the polar flame graph the arc length in the middle of the ring.

What is too small is merged:

- **"N small items"**: two or more files of one folder that are each too small. The block has a dotted texture and takes the color of the file class that holds at least half of its bytes (otherwise **Other**).
- **"+N more"**: whatever is still too small at that level (small folders, a single small file, or a "small items" block that is itself too small), merged into one block in a neutral color, placed last.

Working with merged blocks:

- Double-click one, or select it and press <kbd>Enter</kbd>, to lay out its members one by one, largest first. What still doesn't fit becomes a new "+N more". The breadcrumb ends in "*N* small items" or "+*N* more", and <kbd>Backspace</kbd> takes you back.
- Select one and the details panel explains what it is.
- In its context menu, **Open**, **Show in Explorer**, the terminal and **Copy path** are unavailable (a merged block is not one place on disk), and it can't be tagged. **Add to delete basket** adds the whole block with its members. The <kbd>Delete</kbd> key does not add merged blocks; use the menu.

Raise **Minimum block size** for a calmer picture with fewer, larger blocks; lower it to see more individual files.

## Free and unknown space

When the zoom root is a whole volume you scanned (for example `C:\` or `/`), two more blocks appear on the first level and are sorted with the rest:

- **Free space**: the volume's free space as the system reports it. Green stripes with a solid outline.
- **Unknown space**: the used space the system reports minus everything the scan counted. That is usually places the scan could not read and space the system reserves. Gray stripes with a dashed outline. It is not drawn when the difference is zero or less. While the scan runs it is called **Unknown space · not scanned yet** and shrinks as the scan goes on.

| Keys | Toolbar | Command palette |
|---|---|---|
| <kbd>F</kbd> | **Free space** chip | **Show/hide free space** |
| <kbd>U</kbd> | **Unknown space** chip | **Show/hide unknown space** |

- Turning a block off redraws the rest to fill the view, so you see the scanned files at a larger scale.
- New views follow **Show free space in new views** and **Show unknown space in new views** in **Settings › Visualization**.
- They disappear once you zoom into a folder, and are not drawn in comparisons or while a filter hides non-matches. You can't zoom into them or tag them.
- In the flame graphs they are segments of the first band.

A large unknown space is worth a look: scanning with more rights usually makes it smaller. See [Troubleshooting](../troubleshooting/).

## The Recycle Bin

What you deleted into the Recycle Bin (the Trash on macOS) still takes up space until the bin is emptied. SpaceKnife marks it so you don't mistake it for files you use:

- Everything in the bin is shaded and cross-hatched inside a coral dashed outline.
- The bin itself carries a badge: **Recycle Bin · emptying frees 12.3 GB** (**Trash · …** on macOS). It also shows as the root bar or center disc when you zoom into the bin in a flame graph.
- The hover card says **In the Recycle Bin: the space comes back when the bin is emptied**.
- With **Moving** (the default), the dashes march and a band of light sweeps across the bin now and then. **Reduce motion** holds them still.

The bins it knows: `$Recycle.Bin` at the top of each Windows drive; `~/.Trash` and `.Trashes` at the top of a volume on macOS; `~/.local/share/Trash` and `.Trash-<user id>` at the top of a drive on Linux (the freedesktop.org Trash, used by GNOME, KDE and most file managers; `rm` deletes without one). A scan of the whole drive includes the bin; a scan of one folder does only when the bin is inside it.

While SpaceKnife monitors the scan, moving files to the bin moves their blocks into it, and emptying the bin turns that space into free space.

Choose **Moving**, **Still** or **Off** in **Settings › Appearance › Treemap visuals › Recycle Bin effect**.

To leave the bin out of the picture, press <kbd>R</kbd> or click the **Recycle Bin** chip next to **Unknown space** (**Trash** on macOS). The chip is there only when the scan holds a bin, and not in comparisons. With it off, the bin takes no room and the rest grows to fill the view. Its bytes are not counted as unknown space, and a view zoomed into the bin keeps showing it. New views follow **Settings › Visualization › Geometry › Show the Recycle Bin in new views**.

## Hidden folders

Some folders are big and you already know why: your music, your movies, a game library. List them in **Settings › Visualization › Hidden folders** and they take no room in the picture, so the other blocks grow to fill it. Nothing is listed by default.

The quickest way: right-click the folder's block (or bar, or sector) and choose **Hide this folder from the picture**. Its path goes on the list at once and the folder leaves the picture; if **Hide folders** was off in that view, it comes on. In the settings you can also type a folder's full path and press <kbd>Enter</kbd> (or click **Add**), or click **Browse…** in the app.

To bring one folder back for good, right-click it where it is drawn (with **Hide folders** off, or while zoomed into it) and choose **Stop hiding this folder**, or take it off the list in the settings. The command palette has both commands for the selected folder: **Hide this folder from the picture** and **Stop hiding this folder**, with the folder's name as their status. Neither is there for files and small items blocks; for the scan's root, the MFT quick scan's `$NTFS metadata` and `$Orphaned files` (they have no place on disk) and in a snapshot comparison they are grayed out, and hovering them says why. In headless mode the browser can use them too: the list belongs to the computer the files are on.

- When a scan holds a folder of the list, **Hide folders** appears among the switch chips in the toolbar, also while the scan runs. Its tooltip says how many of the listed folders the scan holds. Click it, press <kbd>H</kbd> or run **Show/hide the folders listed in settings** in the command palette to bring the folders back; do it again to hide them.
- A new view opens with them hidden. A new split pane takes the switch from the focused pane, as it does the Recycle Bin's.
- Zoomed into a hidden folder, or into a folder inside one, it shows as usual; folders listed inside it stay hidden. Locating a hidden folder from a list (the results list, or **Show in treemap** in the log panel) zooms into it.
- The root of a scan is never hidden, and can't be added from the menu.
- Only the picture changes: the scan, the details panel, exports and the lists still count everything. The hover card of a block that is partly in a hidden folder says how much of it is in hidden folders and not drawn.
- It has no effect in a snapshot comparison.
- On Windows and macOS the case of a path doesn't matter; on Linux it does.

## While a scan runs: the breathing outline

The picture fills in while the scan runs, several times a second. You can select, hover, zoom, go back, change the level and switch the visualization the whole time.

- A folder that has been found but not read yet is a striped block that says **Waiting to scan…**. It opens once its contents are read.
- Folders still being read, up to three levels below the zoom root (and the zoom root itself), **breathe**: an accent-colored outline glows and fades slowly. Inner levels breathe a little later than outer ones, so the glow ripples inward.
- With **Reduce motion** on, the outline stays still.

The breathing outline and the change flashes share one switch: **Settings › Visualization › Flash changed blocks**.

## Change flashes

After the scan, live monitoring keeps the picture up to date (see [Live monitoring](../monitoring/)). When a file is added, deleted or changes size, its block flashes: a yellow outline with a glow (dark amber in the light theme), two pulses, then it fades.

- When the changed item is not drawn on its own (too small, merged, or inside a collapsed folder), the block that holds it flashes. In the flame graphs, a change inside the zoom root that falls on no bar or sector flashes the root bar or the center disc.
- With **Reduce motion** on, there is no flashing. The changed block shows a static badge with the change, for example "+212 MB", for about ten seconds, where it fits.
- Turn flashing off with **Settings › Visualization › Flash changed blocks**.

## In a comparison

When you compare a scan with a snapshot (see [Snapshots and comparison](../snapshots-compare/)), all three visualizations show changes instead of sizes:

- Area, length or angle is the amount of change. A folder's size line shows its net change, such as "+14.8 GB" or "−5.7 GB".
- Orange means growth, in four tiers, and blue means decrease, in three. The tiers are 1, 3 and 8 GB, and step down to smaller units when all changes are small; the side panel's legend shows the current bounds.
- Items that are new since the base get a **New** badge when the block is big enough. Deleted items appear as decrease, sized by what they were in the base.
- The **Coloring** group becomes **Changes shown** with **All**, **Growth**, **Decrease** and **Moved**; <kbd>C</kbd> steps through these instead of the colorings.
- There are no free or unknown space blocks, so <kbd>F</kbd> and <kbd>U</kbd> do nothing. Split view is not available.
- <kbd>Esc</kbd> first clears the selection; pressed again with nothing selected, it leaves the comparison.

## Settings that shape the picture

The defaults, the initial detail level and the "in new views" switches only affect views opened afterwards; everything else applies at once to the open views. See the [Settings reference](../settings/) for the full list.

| Setting | Where | Effect |
|---|---|---|
| Default visualization for new views | Appearance › Visualization | Treemap, flame graph or polar flame graph |
| Default treemap coloring | Appearance › Coloring | Classes by default |
| Default coloring for flame graphs and polar flame graphs | Appearance › Visualization | Branch by default |
| Class detail | Appearance › Coloring | Medium by default |
| Class colors | Appearance › Coloring | Several colors per class by default |
| Point out known places, Mark style | Appearance › Treemap visuals | On by default, marked with a short bar |
| Reduce motion | Appearance › Animation | Instant zoom and switching, badges instead of flashes, still outlines |
| Level contrast, Border contrast | Appearance › Treemap visuals | How much folder levels and block edges stand out |
| Highlight halo levels | Appearance › Treemap visuals | How many ancestors light up on hover or selection (0 to 10) |
| Hover highlight, Selection shadow, Mouse trail | Appearance › Treemap visuals | Outline under the pointer, shadow under the selection, fading trail |
| Font size | Visualization › Geometry | 80 to 140 %; also scales bar and ring sizes |
| Minimum block size | Visualization › Geometry | When small items are merged |
| Block proportions | Visualization › Geometry | Treemap only: taller or wider blocks |
| Initial detail level | Visualization › Geometry | Level of new views |
| Show free space / unknown space in new views | Visualization › Geometry | Start values of <kbd>F</kbd> and <kbd>U</kbd> |
| Show the Recycle Bin in new views | Visualization › Geometry | Start value of <kbd>R</kbd> |
| Folders to hide | Visualization › Hidden folders | Folders left out of the picture while **Hide folders** (<kbd>H</kbd>) is on; new views start with it on |
| Sort by size | Visualization › Geometry | Largest first, or by name |
| Flame graph direction | Visualization › Flame graph | Root at bottom or at top |
| Zoom animation duration | Visualization › Animation | 0 to 600 ms, 250 by default; 0 turns it off |
| Flash changed blocks | Visualization › Change highlights | Change flashes and the breathing outline |

## Keys on this page

| Keys | Action |
|---|---|
| <kbd>V</kbd> / <kbd>Shift</kbd>+<kbd>V</kbd> | Next / previous visualization |
| <kbd>C</kbd> | Next coloring (in a comparison: next **Changes shown** option) |
| <kbd>Shift</kbd>+<kbd>C</kbd> | Class detail: coarse → medium → fine (with another coloring, switches to **Classes** first) |
| <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> | Raise / lower the detail level |
| <kbd>F</kbd> | Show or hide free space |
| <kbd>U</kbd> | Show or hide unknown space |
| <kbd>R</kbd> | Show or hide the Recycle Bin (when the scan holds one) |
| <kbd>H</kbd> | Hide or show the folders listed in settings (when the scan holds one of them) |
| Double-click, <kbd>Enter</kbd> | Zoom in, also into merged blocks |

Single-letter keys don't work while you type in a text field, and a focused drop-down list keeps <kbd>C</kbd> and <kbd>V</kbd> for itself. On macOS you can press <kbd>⌘</kbd> wherever this page says <kbd>Ctrl</kbd>. All keys are listed in [Keyboard shortcuts](../shortcuts/); zooming and the rest of the navigation are in [Navigating the picture](../navigation/).
