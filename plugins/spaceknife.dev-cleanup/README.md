# Developer cleanup

**English** · [简体中文](README.zh-CN.md)

An official plugin for [SpaceKnife](https://github.com/DuskXi/SpaceKnife). It lists the folders that developer tools made and can usually make again (`node_modules`, `target`, virtual environments, Unity's `Library`: 23 kinds), project by project. What is deleted is up to you.

![Projects, the largest first, with what was found in them and when their sources last changed](../../docs/images/plugins/dev-cleanup-en.png)

For each project you see how large these folders are and when its sources last changed. Open one to see how it was recognised, what making it again takes, and what does not come back.

![A project opened: what the folder was recognised by, what making it again costs, what is lost](../../docs/images/plugins/dev-cleanup-detail-en.png)

What you tick goes into SpaceKnife's Delete basket. SpaceKnife asks you first, with what it found out about each folder on its own. Whether anything is deleted, you decide in the basket.

![SpaceKnife's own question before anything goes into the Delete basket](../../docs/images/plugins/dev-cleanup-ask-en.png)

## What it doesn't do

- **It deletes nothing**, and ticks nothing by itself.
- **It can't read what is in your files.** It goes by names, places, sizes and dates, so it can be wrong. What it can't tell is listed apart, with the reason. Have a look before you delete.
- **It can't go online.**
- It leaves the caches that projects share (npm, pip, Docker …) alone: it shows where they are and, where the tool has one, its own command to clean them.

## Permissions

| Permission | What for |
|---|---|
| Read scan results (`scan.read`) | to find these folders in a scan |
| Put items in the Delete basket (`basket.stage`) | to put what you ticked there when you press the button |
| Save files (`files.save`) | to save the list as CSV, where you choose |

## Installing it

SpaceKnife 0.3.8 or newer: **Settings › Plugins › Official plugins › Developer cleanup › Install…** Then scan a drive or folder with your projects and press the button above the picture. It has been tried in the whole program on Windows; on macOS and Ubuntu the main steps have been: scanning, the list, putting folders into the Delete basket and taking them out again.

How it recognises each kind: [docs/plugin-dev-cleanup.md](../../docs/plugin-dev-cleanup.md) (Chinese). The pictures show made-up data (`crates/sk-store/examples/mock_dev_pc.rs`), nobody's computer. MIT License.
