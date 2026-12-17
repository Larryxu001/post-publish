# Post Publish

**English** · [中文](#中文说明)

Post Publish sends an Obsidian note, pictures included, into the draft editors of WeChat Official Accounts, X Articles, Zhihu, Xiaohongshu, Weibo, Toutiao, Juejin, Substack and Binance Square. You sign in to each platform once inside Obsidian; the plugin then fills in the title, text and pictures, and you review and press Publish yourself. Several platforms can be sent in one go with batch publishing.

- **Drafts only.** The plugin never publishes for you. The one exception is Binance Square short posts, which have no drafts: they go out only after you confirm a preview.
- **WeChat** goes through the official API, either directly or through a relay server you run yourself (see `server/`).
- **Desktop only.** Signing in happens in windows that need the desktop app.
- Platforms change their editors; if a platform stops working, please open an [issue](https://github.com/Larryxu001/post-publish/issues).

### Install

Search for "Post Publish" in Settings → Community plugins, or download `main.js`, `manifest.json` and `styles.css` from [Releases](https://github.com/Larryxu001/post-publish/releases) into `.obsidian/plugins/media-publish/`.

### Privacy

The plugin reads the note you publish and the pictures it links to, and sends them only to the platforms you choose. Sign-ins stay in a separate browser profile on your computer. AppSecrets and tokens are kept in Obsidian's secret storage. There is no analytics.

<a id="中文说明"></a>

## 中文说明

在 Obsidian 里把一篇笔记连同图片写进各平台的草稿，不用再逐张插图。

> **测试版**：自动测试已通过，各平台还没有完成真实账号的完整验证。平台改版也可能让写入失效，遇到问题请提 [Issue](https://github.com/Larryxu001/post-publish/issues)。

## 支持的平台

| 平台 | 方式 | 说明 |
|---|---|---|
| 公众号 | 官方接口，或复制图文后粘贴 | 接口方式需要自己的中转服务器（见 `server/`），或直连 |
| X 文章 | 登录后在后台写入，写好自动在默认浏览器打开草稿，不用装扩展（插件里用邮箱或用户名登录，浏览器里登录同一个账号） | 需要 X Premium |
| 知乎、小红书、微博 | 登录后写入 | |
| 微博长文 | 登录后写入，或复制图文后粘贴 | |
| 今日头条、掘金 | 登录后写入 | 封面、分类和标签在平台里发布时选 |
| Substack | 登录后写入 | |
| 币安文章（长文） | 登录后写入 | 实验功能 |
| 币安短文 | 官方 API，需要自己的 API Key | 文字加最多 4 张图；没有草稿，预览确认后立刻公开 |

除了币安短文，插件只写草稿，最后的「发布」由你自己检查后点击。

## 安装

1. 在 [Releases](https://github.com/Larryxu001/post-publish/releases) 下载 `main.js`、`manifest.json`、`styles.css`
2. 放进知识库的 `.obsidian/plugins/media-publish/` 文件夹（没有就新建）
3. 重启 Obsidian，在「设置 → 第三方插件」里启用 Post Publish

登录后写入的平台仅支持桌面版。

## 使用

1. 打开要发布的笔记，在命令面板搜索「草稿」，选择平台
2. 第一次使用时，在弹出的窗口里登录平台
3. 检查预览，写入草稿
4. 到平台上检查草稿并发布

一次发多个平台：在发布窗口顶部点「批量发布」（或在命令面板搜索「批量发布」），勾选平台后按一次，插件会逐个写入。某个平台失败不影响其他平台，再按一次只重发没成功的。币安短文没有草稿，会先给你预览，确认后才发。

图片要保存在知识库里，用 `![[图片.png]]` 引用；标题写在笔记属性的 `title` 里。

## 公众号

微信只接受白名单内的固定 IP，所以请求要经过一台固定公网 IP 的服务器。插件默认使用公共中转，不用填令牌，把窗口里显示的 IP 加进公众号后台的 API 白名单即可。公共中转不限次数，但不保证一直可用。

使用公共中转时，AppSecret 和文章会经过这台服务器，程序不保存它们。不放心的话可以换成自己的服务器，没有域名也可以，部署方法见 [server/README.md](server/README.md)。

## 写作 skill

[skills/obsidian-markdown-writer](skills/obsidian-markdown-writer) 可以让 Claude 把想法或初稿写成插件能直接识别的带图笔记，并检查图片、封面和字数。把整个文件夹复制到 `~/.claude/skills/` 即可使用。

## 隐私

- 只有你主动写入草稿时，正文和图片才会发给所选平台；公众号内容会经过你所用的中转服务器（默认是公共中转）
- 平台登录状态保存在本机的独立浏览器分区；设置里显示的账号名也只存在本机
- AppSecret 和中转令牌保存在 Obsidian SecretStorage，不写入插件数据文件。使用公众号中转时，AppSecret 会随请求发给这台服务器，程序不保存

## 开发

```bash
npm install
npm run check
```

## 许可

MIT 许可，见 [LICENSE](LICENSE) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
