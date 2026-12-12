<div align="center">

<img src="resources/app-icon.png" width="96" height="96" alt="Panda 应用图标" />

# Panda

**开源跨平台影音播放器框架 · 覆盖桌面端、移动端、平板端与电视端**

桌面端、iPhone / iPad 与 Android 手机 / 平板共用一套现代 React 界面与多彩实时弹幕引擎，自动适配桌面、平板与手机三种交互形态；Android TV 提供原生遥控大屏体验，支持自定义 TVBox 路线、局域网扫码推送与多网盘账号挂载。收藏记录与观看进度均保存在本地设备。

[![Release](https://img.shields.io/github/v/release/7788dev/PandaTv?style=flat-square&color=2ea44f&label=Release)](https://github.com/7788dev/PandaTv/releases/latest)
[![License](https://img.shields.io/github/license/7788dev/PandaTv?style=flat-square&color=blue&label=License)](LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android%20%7C%20iOS%20%26%20iPadOS%20%7C%20Android%20TV-1f6feb?style=flat-square)](#下载与安装)
[![CI](https://img.shields.io/github/actions/workflow/status/7788dev/PandaTv/ci.yml?style=flat-square&label=CI)](https://github.com/7788dev/PandaTv/actions/workflows/ci.yml)

[下载安装](#下载与安装) · [核心特性](#核心特性) · [界面预览](#界面预览) · [从源码构建](#从源码构建) · [反馈与建议](https://github.com/7788dev/PandaTv/issues/new/choose) · [免责声明](#免责声明)

</div>

<br />

![Panda 桌面端首页：顶部导航与全宽轮播剧照，下方展示横向浏览的内容推荐栏](docs/screenshots/windows-home-062e7a5d3c.webp)

---

## 核心特性

- **全平台统一架构**：桌面端（**Windows / macOS / Linux**）、手机与平板端（**iPhone / iPad iOS 15.0+、Android 手机与平板 API 24+**）共享 React 界面、片库检索、多源播放调度和 Canvas 2D 弹幕引擎。**Android TV（API 22+）** 提供原生大屏焦点体验。应用通过 jsDelivr 刷新[默认线路清单](resources/play-sources.json)，下载失败时使用本机缓存或随包清单。
- **手机与平板专属触控适配**：手机端提供底部四标签栏（首页 / 频道 / 我的 / 设置）、顶部频道切换与 5 列选集网格。手机和平板将播放器、影片信息与选集放在同一页，支持单击呼出控制栏、双击左右快退或快进 10 秒、横屏全屏与安全区适配。平板横屏首页并排展示推荐轮播与榜单。
- **实时弹幕引擎**：桌面、手机与平板共用基于 Canvas 2D 的多源弹幕引擎。**原色**沿用上游颜色并作为默认设置，**全彩**为每条弹幕随机配色，**纯白**统一显示为白色。支持自定义屏蔽词、字号、不透明度、显示区域、滚动速度与弹幕源切换。
- **Android TV 自定义路线与扫码推送**：在电视「线路与直播」页用遥控器直接启停点播线路。手机与电视在同一局域网时，首次扫码即可在手机上管理 TVBox 线路、直播源和推送搜索词。之后在 Panda TV 运行时打开电视显示的管理地址即可继续操作，端口固定为 `9979`。网盘登录支持电视扫码和同一局域网内的手机推送。
- **高可用播放调度**：支持多线路探测、故障自动换线、HLS 广告切片过滤、画质切换和跳过片头片尾。iPhone / iPad 优先使用 WebView 的原生 HLS 能力，Android 使用 `hls.js`。
- **应用内更新与纯本地持久化**：支持应用内版本检测与 Releases 跳转/下载校验；收藏列表、观看历史、搜索记录与个性化设置全部保存在本机私有存储，无云端账号强制绑定。

各端支持 TVBox 单仓、多仓、Base64 和十六进制加密配置，保留站点扩展参数、播放请求头、VIP flags 与解析器配置，均在本地直接运行，无需依赖外部服务。XML/JSON 采集接口（0/1）、HTTP Spider（4）和 JavaScript Spider（3）在所有平台（Windows / macOS / Linux / iPhone / iPad / Android 手机与平板 / Android TV）原生直接运行；Android 专用的 `spider.jar` 爬虫（3）及根 JAR 的 Json / Mix 解析器（2/3）仅在 **Android 手机 / 平板** 与 **Android TV** 本地原生内置支持，桌面端与 iPhone / iPad 不支持需要 `spider.jar` 的站点（同一线路中的 CMS / HTTP / JS 站点仍可正常使用）。相同点播站点在启用多条线路时自动去重。

Android 手机 / 平板与 Android TV 导入包含 Android JAR 的 TVBox 路线时，需在线路详情的「TVBox 插件」或「插件授权」中检查来源和文件指纹后确认执行（Android TV 可通过局域网扫码在手机管理页确认）。仅在信任该插件时授权。插件在独立进程中执行，共用应用权限。网盘凭证同步需要为该插件另外授权。仅在受信任的局域网使用手机凭证推送，电视端网盘扫码登录可直接在网盘 App 中确认。iPhone / iPad 支持解析网页内声明的 HLS/MP4 地址，执行网页脚本的动态解析需要 iOS/iPadOS 17 或更新系统。三组公开配置在 v1.2.8 的历史验收见 [TVBox 兼容性验收报告](docs/tvbox-compatibility-20261210.md)。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/7788dev/PandaTv/releases/latest) 的 **Assets** 区域下载对应设备安装包（各端独立维护，版本号统一在 [`versions.json`](versions.json) 中定义）：

| 目标平台 | 安装包命名格式 | 安装说明 |
| :--- | :--- | :--- |
| **Windows x64** | `Panda-<版本>-Setup.exe` | 双击运行安装向导，按提示完成安装。 |
| **macOS (Apple Silicon)** | `Panda-<版本>-mac-arm64.dmg` | 打开 DMG 拖入「应用程序」；安装包使用 ad-hoc 签名且未公证，若首次启动被拦截，在终端执行 `xattr -cr /Applications/Panda.app` 后重试。 |
| **macOS (Intel)** | `Panda-<版本>-mac-x64.dmg` | 同上，适用于 Intel 芯片 Mac。 |
| **Linux x64 (通用)** | `Panda-<版本>-linux-x86_64.AppImage` | 执行 `chmod +x` 赋予可执行权限后直接运行。 |
| **Linux x64 (Debian / Ubuntu)** | `Panda-<版本>-linux-amd64.deb` | 执行 `sudo apt install ./Panda-<版本>-linux-amd64.deb` 或通过图形包管理器安装。 |
| **Android 手机 / 平板 7.0+ (API 24+)** | `Panda-Android-<版本>.apk` | 直接在手机或平板上安装，自动适配全面屏安全区与横竖屏切换。 |
| **iPhone & iPad (iOS / iPadOS 15.0+)** | `Panda-iOS-<版本>-unsigned.ipa` | 通用真机未签名安装包（同时支持 iPhone 与 iPad，兼容 iOS 15.0–18.x 及更新系统），需自签或通过 AltStore / SideStore / TrollStore 侧载安装。 |
| **Android TV 5.1+ (API 22+)** | `Panda-TV-<版本>.apk` | 传输至电视或机顶盒，使用文件管理器或 `adb install` 安装。 |

> [!TIP]
> - **NAS / Docker 服务端版**：部署到 NAS 或任意 Docker 主机，用 iPhone、iPad 或电脑浏览器直接访问，见 [NAS / Docker 部署](docs/guide/deploy-docker.md)。
> - **完整性校验**：发布页同步提供 `SHA256SUMS.txt` 校验文件，下载后可核对每个安装包的 SHA-256 摘要。
> - **应用内更新**：在 **设置 → 关于 → 检查更新** 中可直接拉取新版；Windows 自动退出并启动覆盖安装，Linux AppImage 支持原地替换重启，`.deb` / `.dmg` 与 Android TV 在校验完成后直接调起系统安装流程，手机与平板端可一键直达最新 Release 下载页。
> - **开发预览版**：可从最新通过的 [CI 构建记录](https://github.com/7788dev/PandaTv/actions/workflows/ci.yml) 的 **Artifacts** 下载各端测试构建。

---

## 界面预览

> 点击预览图可查看原图。片库、搜索与播放画面均使用真实影视数据。手机和平板预览来自浏览器中的移动端构建，按对应设备尺寸截图。

### 桌面端（Windows / macOS / Linux）

按下 `Ctrl + K`（macOS 为 `Cmd + K`）可随时呼出全局搜索框，支持按片名及拼音首字母快速联想；详情页汇总作品简介、演职员与分集导航；播放界面内置多彩实时弹幕、屏蔽词过滤与多线路切换。

| 全局搜索与作品匹配 | 作品详情与分集选择 |
| :---: | :---: |
| [![桌面端搜索结果页，突出展示匹配作品与相关结果](docs/screenshots/windows-search-6a5688cec3.webp)](docs/screenshots/windows-search-6a5688cec3.webp) | [![桌面端详情页展示海报、简介、分集选择与演职人员](docs/screenshots/windows-detail-17db18bb53.webp)](docs/screenshots/windows-detail-17db18bb53.webp) |

| 多彩实时弹幕与屏蔽词设置 | 播放偏好与应用内远程更新 |
| :---: | :---: |
| [![桌面端播放器：画面上方展示多彩滚动弹幕，右下角展开弹幕设置面板，支持色彩模式、屏蔽词过滤与多源切换](docs/screenshots/windows-danmu-3e4fb3321d.webp)](docs/screenshots/windows-danmu-3e4fb3321d.webp) | [![桌面端设置页：提供自动跳过片头片尾、默认开启弹幕及应用内检查更新入口](docs/screenshots/windows-settings-a7845d996f.webp)](docs/screenshots/windows-settings-a7845d996f.webp) |

### 手机端（iPhone / Android 手机）

顶部搜索栏支持拼音首字母联想，底部四标签栏用于切换页面。频道页提供横向筛选与 3 列海报网格。竖屏播放页在播放器下方展示影片信息、收藏入口和 5 列选集。

| 首页推荐与底部导航 | 频道筛选与 3 列海报网格 | 竖屏播放与 5 列选集 |
| :---: | :---: | :---: |
| [![手机端首页展示顶部搜索、频道标签、推荐轮播与底部导航](docs/screenshots/mobile-home-e25ae0771a.webp)](docs/screenshots/mobile-home-e25ae0771a.webp) | [![手机端频道页展示类型、地区、年份筛选与 3 列海报网格](docs/screenshots/mobile-channel-1f982e482c.webp)](docs/screenshots/mobile-channel-1f982e482c.webp) | [![手机端竖屏播放页在播放器下方展示影片简介、收藏入口和 5 列选集](docs/screenshots/mobile-detail-576cb5df47.webp)](docs/screenshots/mobile-detail-576cb5df47.webp) |

### 平板端（iPad / Android 平板）

平板布局使用侧边导航与顶部频道标签。横屏首页并排展示推荐轮播与榜单，竖屏播放页将播放器、影片信息和多列选集放在同一页。

| 横屏首页 | 竖屏播放与选集 |
| :---: | :---: |
| [![平板横屏首页展示侧边导航、顶部搜索、推荐轮播与右侧榜单](docs/screenshots/ipad-home-af963dfe6b.webp)](docs/screenshots/ipad-home-af963dfe6b.webp) | [![平板竖屏播放页展示视频画面、作品简介、收藏入口和多列选集](docs/screenshots/ipad-detail-00ae857277.webp)](docs/screenshots/ipad-detail-00ae857277.webp) |

### Android TV

专为大屏与遥控器 D-Pad 导航打造。从顶部「线路」或「设置 → 线路与直播」打开管理页。已启用的点播线路按启用顺序尝试播放。手机扫码后，可添加和管理 TVBox 单仓、多仓线路及直播源。电视的局域网 IP 以管理页显示为准。导入直播源后可从「直播」入口进入频道列表。

| 频道浏览（含顶部「线路」入口） | 自定义 TVBox 路线与局域网扫码推送 |
| :---: | :---: |
| [![电视端电影频道页展示筛选、排序和海报网格，顶部导航提供线路入口](docs/screenshots/tv-movies-d8c672c6f8.webp)](docs/screenshots/tv-movies-d8c672c6f8.webp) | [![电视端「线路与直播」页提供本地启停；配对信息已遮盖](docs/screenshots/tv-routes-20261210.webp)](docs/screenshots/tv-routes-20261210.webp) |

| 大屏播放控制栏 |
| :---: |
| [![电视端播放器展示播放进度、暂停、下一集、选集、线路、画质、倍速与片头片尾设置](docs/screenshots/tv-player-fcb788ee07.webp)](docs/screenshots/tv-player-fcb788ee07.webp) |

---

## 从源码构建

### 桌面端（Windows / macOS / Linux）

环境要求：**Node.js 24+** 与 **npm**。

```bash
# 安装锁定依赖
npm ci

# 启动开发模式
npm run dev

# 类型检查、单元测试与生产构建
npm run typecheck && npm test && npm run build
```

按平台打包安装包（不触发远端发布）：

```bash
npm run dist:win -- --publish never    # Windows x64 (.exe)
npm run dist:mac -- --publish never    # macOS arm64 + x64 (.dmg)
npm run dist:linux -- --publish never  # Linux x64 (.AppImage + .deb)
```

### Android 手机 / 平板（API 24+）

环境要求：**Node.js 24+**、**JDK 21**、**Android SDK Platform 37** 与 **Build Tools 37.0.0**。

```powershell
# 1. 构建共享移动端前端包并复制到 Android assets
npm run build:mobile
Remove-Item -Recurse -Force android\app\src\main\assets\web -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force android\app\src\main\assets\web | Out-Null
Copy-Item -Recurse -Force dist-mobile\* android\app\src\main\assets\web\

# 2. 运行单测、兼容性 lint 与 APK 构建
cd android
.\gradlew.bat testDebugUnitTest lintRelease assembleRelease
```

### iPhone & iPad 通用 IPA（iOS / iPadOS 15.0+）

环境要求：**macOS**、**Xcode 16+**、**XcodeGen** 与 **Node.js 24+**。

```bash
# 1. 构建共享移动端前端包并复制到 iOS 资源目录
npm run build:mobile
rm -rf ios/App/WebBundle && cp -R dist-mobile ios/App/WebBundle

# 2. 生成 Xcode 工程并打包未签名通用 arm64 IPA
xcodegen generate --spec ios/project.yml
bash ios/ci/package.sh release/ios
```

### Android TV（API 22+）

环境要求：**Node.js 24+**、**JDK 21**、**Android SDK Platform 37** 与 **Build Tools 37.0.0**。

```powershell
npm ci
npm run build:tvbox
cd tv
.\gradlew.bat testDebugUnitTest lintRelease assembleDebug
```

生成的调试包位于 `tv/app/build/outputs/apk/debug/app-debug.apk`。

### 项目结构与验证

| 模块 | 目录与验证方式 |
| :--- | :--- |
| **共享界面与弹幕** | [React 页面、响应式样式与 Canvas 弹幕引擎](src/renderer/)，桌面端经由 [Preload 桥接](src/preload/index.ts) 通信，移动端与平板端经由 [移动端运行时](src/mobile/) 与本地代理通信。 |
| **共享数据与播放核心** | [主进程与跨端共享服务](src/main/) 与 [共享纯逻辑](src/shared/) 负责片库规范化、弹幕聚合、用户状态、片源探测与 HLS 广告过滤。使用 `npm test` 与 `npm run check:rules` 验证。 |
| **Android 手机 / 平板壳** | [Kotlin 轻量 WebView + 本地代理外壳](android/app/src/main/java/app/panda/mobile/)，承载 `npm run build:mobile` 产物，提供防盗链代理、Brotli 弹幕解压、安全区注入与全屏控制。 |
| **iPhone & iPad 通用壳** | [Swift 轻量 WKWebView + NWListener 本地代理外壳](ios/App/)，承载 `npm run build:mobile` 产物，支持 iOS / iPadOS 15.0+（`UIDeviceFamily = [1, 2]`），包含 `PandaTests` 单元测试。 |
| **Android TV 客户端** | [Kotlin 原生客户端](tv/app/src/main/java/app/panda/tv/) 基于原生 Views、Leanback、Media3 与 TVBox 蜘蛛运行时。在 `tv/` 目录运行 `.\gradlew.bat testDebugUnitTest lintRelease assembleRelease`。 |
| **跨端共享规则** | 修改 [规则校准参数](resources/rule-calibration.json) 或 [共享规则](src/shared/rules/) 后，需执行 `node scripts/export-tv-vectors.mjs` 同步测试向量并运行两端测试。 |

构建签名与自动化发布流程请参阅 [发布说明](docs/ci-release.md)，历次版本验证记录见 [交付报告](docs/delivery-report.md)。

---

## 免责声明

> [!IMPORTANT]
> Panda 原创代码的使用与分发适用下方开源协议。第三方服务、扩展和媒体内容各自适用其授权条件。

1. **纯开源播放器框架定位**：本项目由作者独立开源开发，本质上仅为一款**跨平台影音播放器应用框架（播放器外壳与界面交互工程）**，专注于多端界面渲染、解码调度、弹幕引擎与本地记录管理等客户端技术实现。
2. **默认清单中的第三方源仅用于测试播放器框架的可用性和兼容性。** 项目对接或默认配置的第三方数据接口、检索服务、弹幕接口及播放线路，均收集整理自互联网公开资源，与本项目及作者无从属、合作、授权、维护或利益关系。作者无法保证这些源可用、稳定或无广告，也不对片源内容、广告、跳转或使用这些源产生的问题和损失负责。请勿轻信片源中的广告或弹窗，勿点击广告链接、扫码、付款或填写个人信息。
3. **不托管任何媒体内容**：本项目及作者**不搭建、不运维任何视频或资源服务器**，不存储、不缓存、不上传、不分发任何受版权保护的影视文件、海报素材或流媒体数据。
4. **第三方内容与版权处理**：使用第三方接口、扩展或媒体内容时，请遵守适用法律和相应的使用条件。权利人可以通过 [GitHub Issues](https://github.com/7788dev/PandaTv/issues) 提交与项目引用有关的权益问题。

---

## 开源协议

- 原创代码采用 [MIT 许可证](LICENSE) 开源发布。
- 第三方依赖组件及复用代码的许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 友情链接

- [LINUX DO](https://linux.do/)

## Star History

<a href="https://www.star-history.com/?repos=7788dev%2Fpandatv&type=timeline&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=7788dev/pandatv&type=timeline&theme=dark&legend=bottom-right" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=7788dev/pandatv&type=timeline&legend=bottom-right" />
    <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=7788dev/pandatv&type=timeline&legend=bottom-right" />
  </picture>
</a>
