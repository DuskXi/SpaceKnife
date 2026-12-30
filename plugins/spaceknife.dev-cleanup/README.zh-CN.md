# 开发者清理

[English](README.md) · **简体中文**

[SpaceKnife](https://github.com/DuskXi/SpaceKnife) 的官方插件。它按项目列出由开发工具生成、一般能重新生成的文件夹：`node_modules`、`target`、虚拟环境、Unity 的 `Library` 等 23 种。删不删由你决定。

![按占用从大到小排列的项目，写着里面有什么、源码上次改动的日期](../../docs/images/plugins/dev-cleanup.png)

每个项目写着这些文件夹占多少、源码上次是什么时候改的。点开一个，能看到凭什么认出来、重新生成要付出什么、有什么回不来。

![点开一个项目：凭什么认出来、怎么重新生成、会丢什么](../../docs/images/plugins/dev-cleanup-detail.png)

勾选的会放进 SpaceKnife 的删除篮。放之前 SpaceKnife 自己先问你，写的是它自己查到的情况；删不删，再由你在删除篮里决定。

![放进删除篮之前，SpaceKnife 自己的询问](../../docs/images/plugins/dev-cleanup-ask.png)

## 它不做什么

- **不删除任何东西**，也不会自己勾选。
- **读不到文件内容**，只凭名字、位置、大小和时间判断，所以可能认错。拿不准的单独列出，写明原因。删之前请自己看一眼。
- **不能联网。**
- 不动各个项目共用的缓存（npm、pip、Docker 等），只写出它们在哪；工具有自己的清理命令的，也写出来。

## 要哪些权限

| 权限 | 用来做什么 |
|---|---|
| 读扫描结果（`scan.read`） | 在扫描里找出这些文件夹 |
| 放进删除篮（`basket.stage`） | 你按了按钮以后，把勾选的放进去 |
| 保存文件（`files.save`） | 把清单存成 CSV，存在哪由你选 |

## 怎么装

需要 SpaceKnife 0.3.8 或更新的版本：**设置 › 插件 › 官方插件 › 开发者清理 › 安装…**。装好以后扫描放代码的盘或文件夹，再按图上方的按钮。在 Windows 上用整个程序走过一遍；在 macOS 和 Ubuntu 上走过最要紧的几步：扫描、列出来、放进删除篮、再取出来。

每一种凭什么认出来，见 [docs/plugin-dev-cleanup.md](../../docs/plugin-dev-cleanup.md)。图里是编出来的数据（`crates/sk-store/examples/mock_dev_pc.rs`），不是谁的电脑。MIT 许可证。
