# 开发约定

- Post Publish 把笔记写进平台草稿，不替用户点「发布」，也不绕过登录或人机验证。
- 插件 ID `post-publish`、命令 ID 和 SecretStorage 键名发布后不随意更改。项目原名 Media Publish：代码里留着的 `media-publish`（登录分区、密钥名、账号记录、公共接入码、服务器路径）是故意保留的，改了会让已登录的账号和已部署的服务器失效。
- 平台页面写入代码在 `src/page/`，登录窗口在 `src/session/`，公众号中转在 `server/`。
- 图标使用 Lucide，图标按钮保留可访问名称和键盘焦点；样式只作用于插件范围，并检查浅色、深色和窄屏。
- 提交前运行 `npm run check`。不要提交密钥、服务器地址、账号信息或本机路径。
- 发布新版本：更新 `manifest.json`、`package.json`、`package-lock.json`、`versions.json`、`src/update-notes-release.ts`，新增 `docs/releases/版本号.md`，再推送同名标签。
