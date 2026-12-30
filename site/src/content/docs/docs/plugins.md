---
title: Plugins
description: Add features to SpaceKnife. The two official plugins, how to install and update plugins, what they can do and what they can't reach, and what to look at before you install someone else's.
---

Plugins add features to SpaceKnife. A plugin shows up at the side of the window or in a tab of its own. It can read scan results, point at things in the picture, and put items into the [Delete basket](../cleanup/).

**No plugin can delete anything, and none can read what is in your files.** What gets deleted is decided by you, in the Delete basket.

Plugins are off at first, and none comes installed. To use them, open **Settings › Plugins**, switch on **Use plugins**, and install the ones you want.

## Official plugins

### AI assistant

Ask about your scans in your own words, with a model you choose: where the space went, what a folder is, what hasn't been touched for a long time. It looks things up as it answers and draws charts. You can click the paths in its answers, and when you point at an item in a chart, its blocks light up in the picture. It can also put items into the Delete basket; unless you switch that off, you are asked first every time.

![The AI assistant next to a made-up 1.8 TB drive: a chart on the right lists games, videos, AI models, virtual machines and photos with their sizes, the mouse is on the virtual machines, and their blocks are lit in the treemap on the left](../../../assets/plugins/ai-chat-en.webp)

- **You choose whose model it is**: Ollama on your own computer, or Claude, Gemini or a service compatible with OpenAI's. All but Ollama need a key of your own, and that service charges you for it.
- **Only the service you choose gets anything**: your question, where you are looking, and names, paths, sizes and dates from the scan. Never the contents of files. Your user folder is written as `~` in paths unless you switch that off.
- What it says is advice, and it can be wrong. Have a look yourself before you delete.

To use SpaceKnife from another AI tool (Claude, Cursor, VS Code and others) you don't need this plugin: see [AI assistants (MCP)](../ai-assistants/).

### Developer cleanup

Lists, by project, the folders that development tools made and can usually make again: `node_modules`, `target`, virtual environments, build output and more. For each one it says how large it is, when the sources last changed, how it was recognized, and what making it again costs, such as a download or a new build.

![Developer cleanup with made-up data: projects in the middle, the largest first, with what is in them and when their sources last changed; sizes and kinds to choose from on the left, a chart by kind on the right](../../../assets/plugins/dev-cleanup-en.webp)

Tick what may go, and it goes into the Delete basket. This plugin never goes online.

## Install a plugin

**Settings › Plugins** has three ways:

| From | How |
|---|---|
| **Official plugins** | Choose **Install…**. The list is signed; a file that doesn't match it isn't installed |
| **Install from a repository's address** | Enter the address of a git repository, starting with `https://`. If the plugin isn't at the top of it, add `#folder` |
| **Install from a file** | Choose a `.skplugin` file or the plugin's folder |

Whichever you use, you first see every permission it asks for, which addresses it wants to reach, and where it will show up. Untick what you don't want to give; you can change it later on the plugins page. Installing only copies files. Nothing is run.

If GitHub is slow where you are, you can enter the address of a proxy you trust under **Proxy to GitHub**.

## What a plugin can do

Each permission has a switch of its own. What isn't switched on fails when the plugin tries it.

| Permission | What it means |
|---|---|
| **Read scan results** | See file names, paths, sizes and dates, where you are looking and what is selected |
| **Start scans** | Scan folders on this computer, asking you first about large ones; see which drives there are |
| **Read earlier scans** | See saved [snapshots](../snapshots-compare/) |
| **Change the view you are looking at** | Open tabs, zoom, change the picture and its colors, enter a filter, mark items. It always says that the plugin did it, and one click takes you back |
| **Put items in the Delete basket** | You are asked first (you can switch that off on the plugins page), with what SpaceKnife itself found out about them. It can't delete |
| **Use the network** | Reach only the addresses you ticked |
| **Save files** | Save results as a file; you choose where every time |

There is no permission to delete, to run programs or to read what is in files. No plugin has it.

This is how SpaceKnife asks when a plugin wants to put items into the Delete basket:

![SpaceKnife's question, with made-up data: the plugin “AI assistant” wants to put 5 items into the Delete basket, 4.7 GB, listed as node_modules, npm cache, pip cache and crash dumps with their sizes; the buttons below are “Don't” and “Put into the Delete basket”](../../../assets/plugins/ai-chat-basket-en.webp)

## What a plugin can't reach

A plugin's page runs apart from the rest of SpaceKnife. That goes for the official ones too:

- **No network.** To go online it has to ask SpaceKnife, which only connects to addresses you agreed to.
- **None of your files**, and nothing of other plugins.
- **No keys.** A key you enter is kept in the system's credential store unless you choose otherwise. SpaceKnife adds it when something is sent; the plugin never gets it.
- **It can't take SpaceKnife down.** If a plugin hangs or takes too much memory, only that plugin is stopped.

## Update and go back

Plugins never update by themselves. You are told about a new version, and see first how it differs from the one you have. If it asks for more permissions or other addresses, that is pointed out; if you don't agree, you stay with the version you have.

After an update the previous version is kept together with its data. You can go back to it at any time, also offline. Only one is kept: if you go back and then install another version, what you stored in the one you left is gone. The dialog says so first.

## Installing someone else's plugin

SpaceKnife makes only basic checks on plugins from a repository or a file. **They aren't reviewed, and there is no guarantee that they are safe.** The limits above hold for them as well, but it is worth a thought before you install one:

- Do the permissions it asks for fit what it says it does?
- With both **Read scan results** and **Use the network** it can send file names and paths to the addresses you agree to. Whose address is it?
- Is the source public? Do you trust its author?

When SpaceKnife knows of a problem with a plugin, it says so next to it, with the reason and some advice. It doesn't switch the plugin off for you. Whether you use it is up to you.

## Uninstall a plugin

**Uninstall…** on the plugins page deletes it together with what it stored and its keys. **Uninstall, keep data…** leaves the data, so you can carry on if you install it again.

## Limits

- Plugins with code don't run in [headless mode](../headless/), where SpaceKnife is open in a browser.
- Some Linux systems can't start the sandbox of the web engine. Plugins still work there and still can't reach the network or your files, but they have one layer of isolation less. The plugins page says so.

## Write your own

A plugin is a web page, written in TypeScript, with Vue, React or neither. [Write a plugin](../write-a-plugin/) gets one running in a few minutes.
