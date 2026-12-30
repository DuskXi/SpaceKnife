# 官方插件

每个文件夹是一个插件，名字就是它的 id（`spaceknife.` 开头）。怎么写插件见 [docs/plugins.md](../docs/plugins.md)。

## 发布一个插件，或一条风险提示

1. 改好，把 `plugin.toml` 里的 `version` 加大。版本号没变就什么都不发布，工作流会提醒。
2. 合进 `main`。这次推送只改了插件（`plugins/`、`tests/plugins/`、`docs/plugin-*.md`）时，「Official plugins」工作流自己开始；还改了别的（例如发布程序的那次合并），它不签名，要在 Actions 页对 `main` 手动运行一次。插件写着要的 SpaceKnife 比 `main` 上的新（`requires.host`），这里就发不出去：跟着程序一起写的插件，等程序的版本号改好再发。平时的检查（`ci.yml`）按下一个版本算，不会因此变红。
3. 看「Say what is new」写的摘要：最前面两行是条数，新加、改了的提示有几条，新的插件版本有几个；下面是每一条的全文，和每个版本要什么权限、和哪些主机说话。都是你要发的，再批准「Sign」。
   - 它从真正要签的文件里读，每个包和仓库里 `plugins/` 的这个提交逐个文件比过，提示、名字、权限也和原稿逐字比过，不一样就停。看不见的字、会换行的字都写成 `\u{…}`；看到这种写法要当心。
   - **只看这一块**。运行页面上别的摘要（例如「Pack」写的）不算数：那个作业编译整个程序，带着几百个依赖，谁都可能在里面写字。

不发版本、不打标签、不碰程序的 Releases。风险提示写在 [advisories.toml](advisories.toml)，不再提供的版本写在 [unlisted.toml](unlisted.toml)。

在 Linux 上可以把整个流程演练一遍，不联网、不用真的钥匙：

```bash
cargo build -p sk-server --features test-catalog --bin spaceknife-cli
node tools/plugins/rehearse.mjs target/debug/spaceknife-cli
```

## 第一次要准备的（只有仓库的主人能做）

1. **两把钥匙**，在自己的电脑上生成，不经过任何人：

   ```bash
   openssl genpkey -algorithm ed25519 -out official-1.pem
   openssl genpkey -algorithm ed25519 -out official-2.pem
   openssl pkey -in official-1.pem -pubout
   openssl pkey -in official-2.pem -pubout
   ```

   `official-2` 是备用的，离线保存，不放上网。两个**公钥**写在 `crates/sk-core/src/plugins/signed.rs`；`official-1` 的公钥（BEGIN 和 END 中间那一行）也写在 `.github/workflows/plugins.yml` 的 `PUBLIC_KEY`。两处不一致时测试会失败。这一步 2026-12-30 做好了，以后换钥匙时照样改这两处。
2. **环境 `plugin-signing`**：只许 `main`，要你批准（Required reviewers），关掉管理员绕过；里面放机密 `PLUGIN_SIGNING_KEY`，内容是 `official-1.pem` 的全文。
3. **环境 `plugin-publish`**：只许 `main`，不用批准，不放机密。
4. **规则集**：发布的作业拿的是能写仓库内容的令牌，GitHub 没法只给一个分支。给 `main`、`dev` 和标签加上保护，不让工作流的令牌推；`plugin-catalog` 不许强推、不许删除。
5. 分支 `plugin-catalog` 不用自己建：第一次在 Actions 页手动运行，勾上「first」。

泄露了 `official-1` 怎么办：见 docs/plugins.md 第 8.6 节「钥匙」。
