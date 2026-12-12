# Panda 服务端版镜像（NAS / Docker 部署，浏览器访问）。
# 构建：docker build -t panda-web:latest .
# 界面用手机 / 平板的网页包（iPhone 手机布局、iPad 平板布局），由 src/server 的 Node 服务提供页面并代理影视源请求。

FROM node:24-bookworm-slim AS build
WORKDIR /app
# 服务端版用不到 Electron 本体，跳过它的二进制下载
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.mobile.config.ts LICENSE THIRD_PARTY_NOTICES.md ./
COPY resources resources
COPY scripts/build-server.mjs scripts/
COPY src src
# 不走 npm run build:mobile：其中的 versions:sync 会改写 iOS 工程文件，镜像里没有也用不到
RUN npx vite build --config vite.mobile.config.ts \
    && npm run build:server \
    && cp resources/app-icon.png dist-mobile/apple-touch-icon.png

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    PANDA_BIND=0.0.0.0:8790 \
    PANDA_DATA_DIR=/config \
    PANDA_WEB_DIR=/app/web \
    TZ=Asia/Shanghai
WORKDIR /app
COPY --from=build /app/dist-server/server.mjs /app/server.mjs
COPY --from=build /app/dist-mobile /app/web
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/panda/
# /config：访问密码哈希、登录会话、观看记录与设置（JSON 文件）
VOLUME ["/config"]
EXPOSE 8790
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s \
    CMD node -e "fetch('http://127.0.0.1:8790/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "/app/server.mjs"]
