# NAS / Docker 服务端版（浏览器访问）

服务端版把手机与平板的网页界面和一个 Node 代理服务打包进一个镜像，部署在 NAS（绿联、群晖、威联通等）或任意装了 Docker 的电脑上，在 iPhone、iPad、电脑或安卓手机的浏览器里打开即可使用：

- iPhone 等窄屏设备用手机布局，iPad 用平板布局，和 iOS App 的界面一致；电脑浏览器按窗口宽度选手机或平板布局。
- 豆瓣数据、海报、片源播放列表与视频分片都由服务端代为请求，浏览器不受跨域和防盗链限制。
- 收藏、观看记录、搜索记录与设置保存在服务端的 `config` 目录，同一台服务器上的所有设备共用一份。

## 部署

需要 Docker 与 Docker Compose。镜像从源码构建（首次约 1–3 分钟）：

```bash
git clone https://github.com/1010323691/PandaTv.git
cd PandaTv/deploy
cp .env.example .env        # 按需修改端口、运行用户、数据目录
mkdir -p config             # 先建数据目录：不存在时 Docker 会以 root 身份创建，容器里的普通用户写不进去
docker compose up -d --build
```

浏览器打开 `http://<主机地址>:8790`，首次打开时设置访问密码，之后每台设备输入一次密码即可（登录保持 30 天）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `WEB_PORT` | 8790 | 网页端口 |
| `PUID` / `PGID` | 1000 / 100 | 运行用户，生成的文件归属该用户 |
| `CONFIG_DIR` | `./config` | 访问密码哈希、登录会话、观看记录与设置 |
| `BUILD_CONTEXT` | `..` | 源码目录（相对 compose 文件） |
| `PANDA_AUTH` | `on` | 设为 `off` 关闭内置访问密码，仅在已有反向代理鉴权、且只在内网使用时这样做 |

升级：拉取新源码后再执行一次 `docker compose up -d --build`，`config` 目录里的数据不受影响。

## iPhone / iPad 使用建议

- 在 Safari 里点「分享 → 添加到主屏幕」，之后从主屏幕图标打开，没有浏览器地址栏，体验接近 App。
- iPhone 的 Safari 不支持网页全屏和锁定方向：手机竖着点播放器的「全屏」时，页面会整体转成横屏铺满屏幕（参照 AniNest），不用解开旋转锁定；把手机横过来时则按正常横屏显示。iPad 和电脑浏览器不做这种旋转。安卓浏览器会进入网页全屏并尝试锁定横屏。
- 隔空播放（AirPlay）使用 Safari 视频播放器自带的按钮。

## 与 App 的差异

- 没有 App 内的投屏（DLNA / AirPlay 中继）、安装包更新和 Android 专用的 TVBox JAR 插件。
- 设置页「检查更新」不提示安装包；服务端版随镜像升级。

## 安全

- 访问密码只存 scrypt 哈希；同一 IP 连续输错 5 次锁定 15 分钟（按连到服务的地址计：经反向代理访问时所有设备共用代理地址，会被一起锁定）。忘记密码：停止容器，删除 `config/auth/password.json` 后再启动，重新设置。
- 服务端会代为请求任意影视源地址，**不要把端口直接暴露到公网**；需要外网访问时请走 VPN 或带 HTTPS 的反向代理。
- 经反向代理访问时需保留原始 `Host` 请求头（Nginx：`proxy_set_header Host $http_host;`）：服务端拒绝 `Origin` 与 `Host` 不一致的写请求。用 HTTPS 时转发 `X-Forwarded-Proto`，登录 Cookie 才会带 `Secure`。
- 健康检查：`GET /api/health`，镜像的 HEALTHCHECK 使用它。

## 不用 Docker 直接运行

```bash
npm ci
npm run build:web
PANDA_DATA_DIR=./data PANDA_WEB_DIR=./dist-mobile npm run start:server
```

环境变量：`PANDA_BIND`（默认 `0.0.0.0:8790`）、`PANDA_DATA_DIR`、`PANDA_WEB_DIR`、`PANDA_AUTH`。
