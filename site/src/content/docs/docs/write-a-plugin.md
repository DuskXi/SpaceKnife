---
title: Write a plugin
description: Write a plugin for SpaceKnife in TypeScript with Vue or React. Get it running, see every change at once, and pack it into a file you can install.
---

A plugin is a web page. SpaceKnife shows it at the side of its window or in a tab. The page can ask SpaceKnife what is largest in a folder, and can point at things in the picture. You write it the way you write any web page.

You need [Node.js](https://nodejs.org) 22 or later and SpaceKnife 0.3.8 or later.

## Get it running

`spaceknife-cli` comes with SpaceKnife ([where it is](../command-line/#where-the-program-is)).

```
spaceknife-cli plugin new my-plugin
cd my-plugin
npm install
npm run dev
```

Open the address it prints. You see the plugin: the largest folders of a disk. The disk is made up, so you don't have to scan anything first, and your own files don't end up in a screenshot.

This one is written with Vue. For React, use `plugin new my-plugin --template react`. For neither, use `--template vanilla-ts`.

## Change a line

Open `src/App.vue` (with React, `src/App.tsx`), change `{{ item.name }}` to `📁 {{ item.name }}` and save. The page changes at once, without a reload.

Now mistype something: `item.nam`. Your editor marks it: there is no `nam` here, did you mean `name`? Every answer of SpaceKnife has a type, made from SpaceKnife's own code.

The frame around the page is the preview, which stands in for SpaceKnife's window. At the top you can change the scan, the width, the theme and the language. At the side you can switch off permissions, and see what the page has asked for and how long it took.

:::note
The preview is not a sandbox. The page and the frame around it have the same origin, so an npm package in your page can reach whatever data you give it. That is why the disk is made up. To see your own scans, use `SK_DATA=mine npm run dev`; it then answers this computer only. Once it is installed in SpaceKnife, a plugin is kept inside its own page.
:::

## Install it in SpaceKnife

```
npm run pack
```

This checks the types, builds the plugin, has SpaceKnife check it and writes `me.my-plugin-0.1.0.skplugin`. On SpaceKnife's plugins page, choose **Install from a file** and pick it.

SpaceKnife works with that copy, so after a change, pack and install again. To see your changes in SpaceKnife's window as you make them, you don't have to install each time:

1. Run `npm run watch`. It keeps running and builds into `dist` whenever you save.
2. On the plugins page, open the details of your plugin, choose **Develop: follow a folder…** and pick `dist`.

From then on SpaceKnife loads the page again after every build. If you change the permissions, the name or the like in `plugin.toml`, it stops, and you have to install again: users have to agree to those. It also ends when you quit SpaceKnife.

What the page prints with `console.log`, and its errors, are on the plugins page under **Plugin output**.

## What is where

| | |
|---|---|
| `plugin.toml` | What the plugin is called and what it asks for. SpaceKnife reads it before anything runs |
| `src/` | The page |
| `src/largest.ts` | The only place that asks SpaceKnife for data |
| `tests/` | The tests |
| `sdk/` | The types, the preview and what the tests use, of the same version as your SpaceKnife. Leave it as it is |

The page has a global called `sk`. Everything between the page and SpaceKnife goes through it:

```ts
// What the user is looking at: now, and whenever they change the folder, the theme or the language
sk.on("context", (context) => { … });

// Ask something
const { items } = await sk.tools.call("list_children", { scan_id, path, limit: 20 });

// Point at it in the picture
sk.view.reveal({ scan_id, path });
```

After `sk.tools.call("` your editor lists everything you can ask, and which permission each one needs.

To read a complete one, see [Old large files](https://github.com/DuskXi/SpaceKnife/tree/main/examples/plugins/old-large-files): no framework, comments in English and Chinese, and a README that says what you see when you change what.

## Ask once, not in a loop

A drive has hundreds of thousands of folders. If you pick a thousand of them and ask about each, the user waits for more than a minute. If you ask once, it takes about a second.

```ts
// Don't
for (const folder of folders) await sk.tools.call("describe", { scan_id, path: folder });
```

`survey` looks at the whole scan in one go. First give names to what you are looking for, then say which tables you want. Here is every `node_modules`, how large it is and which project it belongs to:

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

It can also add up all files by class, extension or year: `tables: { types: { group_by: ["class"] } }`.

## Permissions

Each `[[permissions]]` entry in `plugin.toml` has a `why`: what you do with it. That sentence is what the user reads before they switch your plugin on.

| Permission | What it allows |
|---|---|
| `scan.read` | Read the open scans: names, paths, sizes, dates |
| `scan.start` | Start scans and list the drives |
| `snapshots.read` | List and open saved snapshots |
| `view.control` | Change the view the user is looking at |
| `basket.stage` | Put things into the Delete basket; whether they are deleted is up to the user. Needs `scan.read` as well |
| `net` | Go online, only to the addresses in the manifest |
| `files.save` | Save a text file where the user says |

There is no permission to delete, to run a program or to read what is in a file. No plugin can do that.

Ask for little. The user can switch off any of them at any time. The call then fails with `error.code` `"PERMISSION_DENIED"`: say what can't be done, and go on with the rest. Switch one off in the preview to try it.

## English and Chinese

SpaceKnife's interface comes in English and Simplified Chinese. Write what the user reads in `plugin.toml` in one of them, and put the other next to it, under `i18n`:

```toml
name = "Space report"
description = "Where the space went."
i18n.zh.name = "空间报告"
i18n.zh.description = "看空间用在哪里。"
```

This works for the name, the description, every `why`, and the titles of addresses, keys, settings and commands. If you write in Chinese first, use `i18n.en`.

- The language codes `en` and `zh` are all you need. `en-US`, `en-GB`, `zh-Hans` and `zh-TW` work too. If there are several for one language, `en` or `zh` comes first, then US English or Simplified Chinese.
- When your own text is in Chinese and the only Chinese translation is in Traditional characters, the Chinese interface shows your own text.
- One language is fine too: both interfaces then show that one.

What your page says is yours to translate. `context.language` is `"en"` or `"zh-CN"`, and `context` comes again when the user switches.

## The look

SpaceKnife gives every page a style sheet. It follows the user's settings, at once when they change: the light or dark theme, the accent colour, the colours they chose for types of files, and reduced motion. Colours and sizes are variables: `var(--sk-text)`, `var(--sk-surface)`, `var(--sk-accent)`. The usual controls are classes:

```html
<button class="sk-button sk-primary">Compare</button>
<input class="sk-input" placeholder="Filter by name" />
<p class="sk-note sk-warning">One of the scans was not finished.</p>
```

The extra classes `sk-primary`, `sk-warning` and `sk-small` only work together with the class they belong to.

A path that is too long should keep its end: `<span class="sk-path"><bdi>{{ path }}</bdi></span>`. Don't leave out the `<bdi>`, or slashes and brackets end up in the wrong place.

The finer groups of file types have no colour variables: their colours are only chosen when a scan is shown.

Your own styles always win. All names are in `sdk/generated/v1.css`. At the side of the window a page can be as narrow as 280 pixels, in a tab it is as wide as the window, so look at both.

## Test it

```
npm test
```

In the tests, `sk` is the real one and the answers are yours:

```ts
const user = standIn({ answers: { list_children: { items: [videos, photos], total: 2 } } });
const page = mount(App);
await vi.waitFor(() => expect(page.text()).toContain("Photos"));
```

`user` does what a user does: `user.change(…)` goes somewhere else, `user.command(…)` chooses a command, `user.deny(…)` switches off a permission. `user.happened` is what the page has done. A mistyped field in an answer is marked in your editor here, too.

## When it takes a while

If something takes more than a moment, the user should see that it goes on and how far it is, and should be able to stop it. SpaceKnife draws all of that. You only say what you are doing:

```ts
import { teller } from "@spaceknife/plugin";

const busy = teller(sk);
await busy.during({ text: "Comparing the two scans", stop: true }, async ({ signal }) => {
  await sk.tools.call("compare_folders", { … }, { signal });
});
```

When the user presses **Stop**, `signal` is aborted and SpaceKnife stops working on it, too. The bar goes away when the work is done, fails or is stopped.

## Easy to forget

- **You don't choose the file names.** Somebody will name a file `<img src=x onerror=…>`. Vue and React show it as text. Don't use `v-html` or `dangerouslySetInnerHTML`.
- **The same goes for tables you save.** A file called `=1+1` becomes a formula in a spreadsheet. Write them with `csv` (`import { csv } from "@spaceknife/plugin"`), which takes care of it.
- **Scans change while your page is open.** The user scans another drive, closes a tab or stops a scan. Listen to `context` instead of reading once at the start.
- **Not read doesn't mean empty.** Some folders can't be read (`access_denied` in `flags`), and a scan that wasn't finished has a `state` other than `done`.
- **Say in your own words what went wrong.** `error.message` is English and written for you. Print it with `console.error`, and tell the user what happened and what they can do.
- **Some things aren't there:** `localStorage`, pictures and scripts from elsewhere, `alert`. Keep data in `sk.store`, and put everything else into the plugin.

## Publish it

SpaceKnife installs from a git tag. It only copies files and runs nothing, so the tag has to contain the built plugin. There is a command for that:

```
npm run release
```

It puts the build into a commit of its own, tags it with the version from `plugin.toml`, leaves your branch alone and tells you how to push. Others then enter the address of your repository under **Install from a repository's address** on the plugins page.

Before packing and publishing, the build is searched for paths of your computer and for your user name, because everybody who installs the plugin can read them. If there are any, it stops and says in which file and line. If one is meant to be there, add what was shown: `npx sk-plugin release --allow "C:/Users/mary"`.

- Don't change the `id` after publishing: settings and data belong to it.
- Don't move a published tag. If something is wrong, publish the next version.
- Under `[requires]`, set `host` to the oldest SpaceKnife you have tried.

## Without a framework or a build

In the end a plugin is just a folder. These three files are a plugin you can install:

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
why = "To list the largest things in the folder you are looking at."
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

Check it with `spaceknife-cli plugin check .`, then install the folder from the plugins page. Scripts have to be in files of their own: those written into the HTML don't run.

Every interface is described in full in [docs/plugins.md](https://github.com/DuskXi/SpaceKnife/blob/main/docs/plugins.md) (in Chinese).
