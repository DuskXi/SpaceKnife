# AI assistant

English | [简体中文](README.zh-CN.md)

Ask a model of your choice where your disk space went. It looks things up in your SpaceKnife scan, answers in plain words with charts, and shows on the map what it talks about.

![The map on the left, the conversation with a chart on the right](../../docs/images/plugins/ai-chat-en.png)

- **Every place is a link.** Click a path in the answer to go there. Point at a bar in a chart, and it lights up on the map.
- **Numbers are checked.** Sizes in an answer are compared with what SpaceKnife found, and marked when they don't match.
- **It can't delete anything.** It can suggest items for the Delete basket. SpaceKnife asks you first unless you turn that off, and deleting is up to you.

The model can still be wrong. Look before you delete.

<p>
  <img src="../../docs/images/plugins/ai-chat-basket-en.png" width="49%" alt="SpaceKnife asks before anything goes into the Delete basket">
  <img src="../../docs/images/plugins/ai-chat-settings-en.png" width="49%" alt="Choosing a service and a model">
</p>

## What it sees

- **It sees** the names, sizes, dates and kinds of the files in your scans and snapshots, your drives and their free space, what is in the Delete basket, and where you are: the open folder, the selected item and the filter (you can turn all three of these off).
- **It never sees** what is inside your files, or your API keys: SpaceKnife adds the key to the request itself.
- **What it looks up goes to the service you choose**, with your question. File names can say a lot about you. With a model running in Ollama on your own computer, SpaceKnife sends them no further than Ollama. Your user folder is written as `~` unless you change that.
- **Conversations are saved on your computer**, not encrypted, with the file names in them. You can delete them in the panel; uninstalling the plugin deletes them too, unless you choose to keep its data.

## Services

Ollama, Claude, Gemini, and any service with an OpenAI-compatible interface. Online services usually need your own API key and bill you for its use; the panel shows an estimate for models whose price it knows. Claude has been tried with the real service. Ollama was tried with a real local model in an earlier version; changes since then, and Gemini and OpenAI-compatible services altogether, have only been tested against stand-ins written from their documentation.

## Install

You need SpaceKnife 0.3.8 or later. Open Settings › Plugins, find AI assistant under Official plugins, and choose Install…. Tick Claude or Gemini there if you want to use one of them; for Ollama and OpenAI-compatible services you enter the address in the plugin's settings (Ollama on your own computer is usually at `http://127.0.0.1:11434`; the port in the picture is from our test setup). It can reach nothing you haven't ticked or entered. Then open the panel from its icon in the title bar, choose the service and a model, and enter your key if it needs one.

## Permissions

| Permission | Why |
|---|---|
| Read scan results | to see what is there and how large it is |
| Start scans | to scan a folder you ask about |
| Read earlier scans | to tell what has grown since |
| Change the view you are looking at | to show you what it talks about; one click puts it back |
| Put items in the Delete basket | to suggest what could go; SpaceKnife asks you each time, unless you turn that off |
| Use the network | to reach the service you choose, and public price and model lists when you ask for them |
| Save files | to save a conversation where you choose |

*The pictures show a made-up disk. The answers in them were written by a real Claude model.*
