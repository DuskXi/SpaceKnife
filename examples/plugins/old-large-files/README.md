# Old large files

[中文](README.zh-CN.md)

A small but complete plugin for SpaceKnife, made to be read. It lists the largest files in the folder you are looking at that nobody has changed for a long time. Point at one, and it lights up in the picture. Click it, and the picture goes there.

![The plugin at the side of SpaceKnife's window: a list of old, large files, each with a bar for its share; the one under the pointer is lit up in the picture](../../../docs/images/plugins/old-large-files-en.png)

It is plain TypeScript, with no framework. Every comment is there in English and in Chinese.

This example is for reading. To begin a plugin of your own, use the template `vanilla-ts`, which has the same shape and less in it (see [Make it yours](#make-it-yours)).

## Run it in five minutes

You need:

- [Node.js](https://nodejs.org) 22 or later
- [SpaceKnife](https://spaceknife.kaltsit.dev) 0.3.8 or later

**1. Get the files.** With git:

```
git clone --depth 1 https://github.com/DuskXi/SpaceKnife
cd SpaceKnife/examples/plugins/old-large-files
npm install
```

Without git: on GitHub, choose **Code › Download ZIP**, unpack it, and run the last two lines in there. The folder needs the rest of the repository around it.

**2. Say where `spaceknife-cli` is.** It was installed together with SpaceKnife, and answers the questions of the plugin while you develop.

Windows, in PowerShell:

```powershell
$env:SPACEKNIFE_CLI = "$env:LOCALAPPDATA\Programs\SpaceKnife\spaceknife-cli.exe"
```

Windows, in the Command Prompt:

```bat
set SPACEKNIFE_CLI=%LOCALAPPDATA%\Programs\SpaceKnife\spaceknife-cli.exe
```

macOS:

```
export SPACEKNIFE_CLI=/Applications/SpaceKnife.app/Contents/MacOS/spaceknife-cli
```

On Linux, the deb and rpm packages need nothing here. Is yours a portable copy, or installed for all users? Then it is somewhere else: [all places](https://spaceknife.kaltsit.dev/docs/command-line/#where-the-program-is). This holds for one terminal window, until you close it. `npm run dev` and `npm run pack` need it, so in a new window say it again.

**3. Start it.**

```
npm run dev
```

Open the address that it prints, `http://localhost:5173/`. This is the preview. In its middle is the plugin: it has found 72 files, backups and family films, and lists the 20 largest. The disk is made up (and another one than in the picture above), so you don't need a scan of your own.

What is around the plugin stands in for SpaceKnife's window. At the top you change the scan, the width, the theme and the language. At the right you take permissions away; below that is a list of what the page has asked for. Try each once, and look at what the plugin says. There is no picture in the preview: when you point at a file, click it or press the button, that only adds a line to the list (`hover`, `reveal`, `show`).

To stop it, press <kbd>Ctrl</kbd>+<kbd>C</kbd> in the terminal window.

## What each file is for

| File | What it does |
|---|---|
| `plugin.toml` | What SpaceKnife knows of the plugin before it runs: name, permissions and why, one setting |
| `index.html` | The empty page |
| `src/main.ts` | Decides what is shown and when to look again. **Begin here** |
| `src/files.ts` | Every question to SpaceKnife |
| `src/page.ts` | Draws the list; hands clicks and the pointer on to the picture |
| `src/texts.ts` | Every word on the page, in English and Chinese |
| `src/style.css` | The little that SpaceKnife's own style doesn't have |
| `tests/plugin.test.ts` | What a user does and sees, tried without SpaceKnife |

`package.json`, `tsconfig.json` and `vite.config.ts` are for the tools, and nearly the same in every plugin. `.npmrc` is only needed in this repository.

## Change something

Leave `npm run dev` running. When you save, the page has the change. Take each change back before the next one, so that you see what it did.

| In | Change | What you see |
|---|---|---|
| `src/texts.ts` | `showOnlyThese: "Show only these in the picture"` to words of your own | The button says so. For the Chinese one, change the line in `zh` |
| `src/page.ts` | `--sk-chart-1` to `--sk-chart-2` | Orange bars instead of blue ones, in the light and the dark theme |
| `src/files.ts` | `LARGE = "100 MB"` to `"20 MB"` | 2,227 files instead of 72, now with photos and music. The sentence above the list says 20 MB too |
| `src/files.ts` | `MOST_ROWS = 20` to `5` | Five files, and "These are the 5 largest." below them |
| `plugin.toml` | `default = "1y"` to `"6mon"`, then reload the browser page | An 84.1 GB disk image comes first. With `"2y"` there is nothing, and the page says so |

**A larger one: the folder of each file.** The list says `image-006.bak`, but not where that is. Every file has a `path`, so show the folder in place of the date. In `src/page.ts`, in `row`, replace the line that begins with `const changed =` by these two:

```ts
  const slash = Math.max(file.path.lastIndexOf("\\"), file.path.lastIndexOf("/"));
  const changed = file.path.slice(0, slash);
```

Save, and below each name is its folder. Now run `npm test`, in a second terminal window: one test fails, because it still expects the date. That is what the tests are for. In `tests/plugin.test.ts`, search for `Changed May 15, 2024` and put `S:\\Videos` in its place, twice: all pass again.

**One more choice in the setting: three years.** The choices are in `plugin.toml`, and their words on the page in `src/texts.ts`. So this needs two places:

1. In `plugin.toml`, below the line with `"2y"`: `{ value = "3y", title = "Three years", i18n.zh.title = "三年" },`
2. In `src/texts.ts`, in both lines `periods`, one for each language: `"3y": "three years"` and `"3y": "三年"`.

The value is a time as SpaceKnife's [filter](https://spaceknife.kaltsit.dev/docs/filtering/) writes it. If you forget the second place, the page says "3y", and `npm test` tells you. To see it in the preview, make it the `default` for a moment.

## Add a language

As an example, Japanese:

1. In `src/texts.ts`, copy everything from `const zh: Texts = {` to its `};`, name the copy `ja` and translate it. If you forget a line, the editor and `npm run check` tell you which.
2. In the same file, add it to the list: `const languages: Record<string, Texts> = { en, zh, ja };`
3. In `plugin.toml`, add a section `[i18n.ja]` with `name` and `description`, and beside every `i18n.zh.…` one with `i18n.ja.…`. What has no translation is shown in English.

SpaceKnife itself speaks English and Chinese so far. Your third language is used as soon as SpaceKnife has it, and not before. To look at the page in it now, write `{ en: ja, zh }` in step 2 for a moment and choose **English** in the preview.

## Pack and install it

In a terminal window that knows `SPACEKNIFE_CLI` (step 2 above):

```
npm run pack
```

This checks the types, builds the plugin into `dist`, has SpaceKnife check it, and writes `lenny.old-large-files-1.0.0.skplugin`.

1. In SpaceKnife, open **Settings › Plugins**. At **Install from a file**, press **Choose file…** and pick it.
2. SpaceKnife shows what the plugin can do, and each permission with a tick. What comes after "The author says" are the lines `why` of `plugin.toml`. Press **Install and enable**.
3. Go to the tab of a scan, and press the plugin's icon at the top right of the window.

The setting, **Not changed for**, is in **Settings › Plugins** as well: press **Details** beside the plugin.

SpaceKnife works with a copy. After a change, pack and install again. Or let it follow you: run `npm run watch`, press **Develop: follow a folder…** in the plugin's **Details**, then **OK**, and pick `dist`. Then every save is in SpaceKnife's window at once.

## Make it yours

The example belongs to SpaceKnife's repository, and leans on it. A plugin of your own needs a folder of its own. Make one from the template, somewhere outside of this repository, and put the example's files over it:

1. Go to the folder where your projects are, and make the new one with the variable from above. In PowerShell:

   ```powershell
   & $env:SPACEKNIFE_CLI plugin new my-old-files --template vanilla-ts
   ```

   On macOS and Linux:

   ```
   "${SPACEKNIFE_CLI:-spaceknife-cli}" plugin new my-old-files --template vanilla-ts
   ```

2. In `my-old-files`, delete `src` and `tests`. Copy `src`, `tests`, `index.html`, `icon.svg` and `plugin.toml` from the example to there. `package.json` and the folder `sdk` stay as the template made them.
3. In `plugin.toml`, change these: `id`; `author`; `name` and `description`, **both** at the top and under `[i18n.zh]`; `version` to `"0.1.0"`; and the first line to `#:schema ./sdk/generated/plugin.schema.json`.
4. Write a few words of your own in `README.md`. It goes into the plugin.
5. In `my-old-files`, run `npm install`, then `npm run dev`. If the example's preview is still running, stop it first. (Your own plugin remembers where `spaceknife-cli` is. The variable is not needed there.)

**To publish it**, commit everything to a git repository of your own, then:

```
npm run release
```

This tests and builds the plugin, puts the build into a git tag named after `version` in `plugin.toml`, and prints the command that pushes it. After that, others enter the address of your repository in **Settings › Plugins**, at **Install from a repository's address**. For the next version, change `version` first; a tag that is out never moves.

More on all of this: [Write a plugin](https://spaceknife.kaltsit.dev/docs/write-a-plugin/).

## When something goes wrong

| What happens | Why, and what to do |
|---|---|
| PowerShell: "running scripts is disabled on this system" | Windows doesn't let PowerShell run `npm`. Write `npm.cmd` instead, as in `npm.cmd run dev`, or use the Command Prompt |
| `npm install` can't find `packages/plugin-sdk` | The folder was copied out of the repository. Go back to it, or see [Make it yours](#make-it-yours) |
| `Can't run spaceknife-cli` | Step 2 is missing, or was done in another terminal window |
| The preview is there, but no scan can be chosen at the top | The same. The reason is in the list at the right, in red |
| The page doesn't have a change in `plugin.toml` | The preview reads it once. Reload the browser page |
| SpaceKnife still shows the old plugin | It works with its copy: pack and install again |
| A call fails with `PERMISSION_DENIED` | `plugin.toml` doesn't ask for the permission, or the user took it away. The editor shows for each tool what it needs |
| In a list of your own: the block in the picture goes dark again at once | Your list is drawn again whenever `context` comes, also when something is only selected. `src/main.ts` compares first |
| After a quick change of folder, the old folder's list appears | A late answer. `src/main.ts` ends the earlier question with `current.abort()` |
| "Nothing found", but there is something | The scan is still running. `src/main.ts` waits for its end |
| A picture or script from the internet doesn't load, `localStorage` isn't there | Plugins don't have them. Put files into the plugin, and keep things with `sk.store` |
