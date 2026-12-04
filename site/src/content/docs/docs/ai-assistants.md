---
title: AI assistants (MCP)
description: Let an AI assistant that speaks MCP (Claude, Cursor, VS Code and others) scan with SpaceKnife, see where the space went and find what can be cleaned up. It can't delete anything.
---

SpaceKnife speaks [MCP](https://modelcontextprotocol.io), the protocol AI assistants use for tools. An assistant connected to SpaceKnife can scan drives and folders, tell you where the space went, search with the [filter syntax](../filtering/), and list the folders SpaceKnife knows can be cleaned up (caches, temporary files, build output, installers), each with what it is and how to clean it safely.

**An assistant can't delete anything through SpaceKnife.** The most it can do, connected to the app, is put items into the [deletion basket](../cleanup/), where they wait for you: you look at them and delete them in the app, or take them out.

## Two ways to connect

| | The assistant starts SpaceKnife | The assistant connects to the app |
|---|---|---|
| How | The assistant runs `spaceknife-cli mcp` itself | **Settings › Advanced › AI assistants (MCP)**: turn on **MCP server** |
| SpaceKnife open? | No | Yes |
| What it sees | The scans it makes, and the saved snapshots | Also the scans you have open in the app |
| Deletion basket | No | It can put items into it for you |
| Where | Only the assistant that started it talks to it | This computer only (`http://127.0.0.1:47330/mcp`), with a token |

**Settings › Advanced › AI assistant connections** copies the configuration for either way, ready to paste into the assistant's MCP settings (the `mcpServers` form most assistants read):

- **Connect to SpaceKnife while it runs**: **Copy configuration** gives the address and the token; **Copy token** only the token. Both work only while the server listens.
- **Started by the AI assistant**: **Copy configuration** gives the path of `spaceknife-cli` next to the app, with `mcp`. SpaceKnife needn't be open for this, and the switch can stay off.

For an assistant that is set up with a command, the stdio form is:

```json
{ "mcpServers": { "spaceknife": { "command": "C:\\Program Files\\SpaceKnife\\spaceknife-cli.exe", "args": ["mcp"] } } }
```

The program is next to the app: see [Where the program is](../command-line/#where-the-program-is).

## What the assistant can do

| Tool | What it does |
|---|---|
| List drives | The drives of this computer with their size, used and free space |
| Scan | Scans folders or drives (reading only) and waits for the result. It lists every folder; with `auto` it may use the MFT quick scan on Windows, which asks for administrator rights |
| Scan status, List scans | A scan's progress or totals; the scans open now |
| Describe | A path: its size, files and folders, the largest files, the space by file class, the largest items, and what SpaceKnife knows about the folder |
| List children | A folder's items, largest first or by name |
| Find | Files matching a [filter](../filtering/), such as `*.iso;>1gb` or `m>1y;>100mb`, optionally only under a path |
| Cleanup candidates | Folders the [cleanup rules](../cleanup/) recognise, largest first, with whether and how they can be cleaned. Commands are shown, never run |
| List snapshots, Open a snapshot | The saved [snapshots](../snapshots-compare/), and one opened as a scan |
| Close a scan | Closes a scan the assistant opened. In the app, only you close the scans you opened |
| Stage for deletion (app only) | Puts files or folders into the deletion basket. Protected items (system folders, programs, drive roots) are refused, with why |
| Deletion basket (app only) | What the basket holds, and how much deleting it would free |

Every size is the space taken on disk; logical sizes come along.

## Security

- The server in the app is off until you turn it on, listens on this computer only, and every request needs the token. **Settings › Advanced › AI assistant connections › New token…** makes a new one; assistants with the old token can no longer connect until they get it.
- Web pages can't reach it: requests from another site or with another host name are refused.
- The port is 47330 by default (**MCP port**). If another program uses it, the settings page says so; choose another port.
- What an assistant asks for goes through the same checks as the app's own requests.

## Privacy

What the assistant reads (paths, names, sizes, dates of your files) goes to the assistant, and from there to wherever the assistant sends it, for example an online AI model. SpaceKnife itself sends nothing anywhere; see [Privacy](../updates-privacy/#privacy).
