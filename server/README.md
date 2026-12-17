# 公众号中转：部署到自己的腾讯云服务器

微信只接受白名单 IP 的请求。这个小程序跑在你的服务器上，替插件访问微信，出口 IP 就是服务器的固定公网 IP。它不保存文章、图片和 AppSecret，也不写进日志；只能建草稿，没有群发接口。

## 需要准备

- 一台有固定公网 IP 的服务器，Node.js 18 以上
- 一个解析到这台服务器的域名（插件只接受 HTTPS）。中国大陆机房的域名需要先完成 ICP 备案
- 腾讯云安全组放行 80 和 443。不要放行 8787

## 步骤

1. 放置程序：

   ```bash
   sudo mkdir -p /opt/media-publish
   sudo cp relay.mjs /opt/media-publish/
   sudo cp media-publish-relay.service /etc/systemd/system/
   ```

2. 生成令牌并写入配置（把 `1.2.3.4` 换成服务器公网 IP）：

   ```bash
   printf 'RELAY_TOKEN=%s\nEGRESS_IP=1.2.3.4\n' "$(openssl rand -hex 32)" | sudo tee /etc/media-publish-relay.env >/dev/null
   sudo chmod 600 /etc/media-publish-relay.env
   ```

3. 启动：

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now media-publish-relay
   ```

4. 配置 HTTPS。用 Caddy 时，`/etc/caddy/Caddyfile` 加入下面几行，然后 `sudo systemctl reload caddy`：

   ```
   wx.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   已经在用 Nginx 的话，在对应站点反向代理到 `127.0.0.1:8787`，并设置 `client_max_body_size 12m;`。

5. 检查：`curl https://wx.example.com/v2/egress-ip` 应返回你的公网 IP。
6. 公众号后台 → 设置与开发 → 基本配置 → IP 白名单，加入这个 IP。
7. Obsidian → Post Publish 设置 → 添加公众号，填中转地址、中转令牌（`sudo cat /etc/media-publish-relay.env` 查看）、AppID、AppSecret，点「测试并保存」。

## 开放给所有人用（可选）

在 `/etc/media-publish-relay.env` 加一行 `PUBLIC_CODE=media-publish` 并重启服务，用户就不用填令牌。接入码是公开的，中转也不限制次数：任何人都能用你的服务器访问自己的公众号，流量由你承担。不加这一行就只认 `RELAY_TOKEN`。

服务器如果通过 NAT 网关上网，`EGRESS_IP` 要填 NAT 的公网 IP；可用 `curl https://myip.ipip.net` 核对。

## 没有域名时：直接用服务器 IP

装好上面的中转服务后，以 root 运行 `bash setup-ip-https.sh 服务器公网IP`（需要 nginx，且 80、443 端口对外开放）。脚本会：

- 从 Gitee 镜像安装 acme.sh，并在 Let's Encrypt 注册账户（运行即表示同意其服务条款）
- 申请约 6 天有效的 IP 证书，由 root 的 crontab 自动续期
- 新增 `/etc/nginx/sites-available/media-publish-ip`，把 `https://IP/v2/` 转给中转；nginx 检查不通过时自动撤掉

插件里的中转地址填 `https://服务器公网IP`。
