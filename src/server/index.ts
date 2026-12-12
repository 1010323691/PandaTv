// Panda 服务端版：NAS / Docker 部署，浏览器访问。
// 复用手机 / 平板的网页包（dist-mobile），并用 Node 实现 App 壳里本地代理的 /__panda/* 协议
// （见 android/app/src/main/java/app/panda/mobile/LocalProxyServer.kt），前端无需区分运行环境。
// 投屏、TVBox 原生插件、安装包更新属于 App 壳能力，服务端版不提供。
import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, promises as fs, statSync } from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Auth } from './auth'
import { loginPage } from './login-page'
import {
  decodeBase64Url, decodeBody, isHttpUrl, isPlaybackHeader, MAX_ROUTE_BYTES, MOBILE_UA, openUpstream, readBody,
} from './upstream'

declare const __PANDA_VERSION__: string

const VERSION = typeof __PANDA_VERSION__ === 'string' ? __PANDA_VERSION__ : '0.0.0'
const DATA_DIR = resolve(process.env.PANDA_DATA_DIR ?? './.tmp/server-data')
const WEB_DIR = resolve(process.env.PANDA_WEB_DIR ?? './dist-mobile')
const [BIND_HOST, BIND_PORT] = (() => {
  const raw = process.env.PANDA_BIND ?? '0.0.0.0:8790'
  const colon = raw.lastIndexOf(':')
  return [raw.slice(0, colon) || '0.0.0.0', Number(raw.slice(colon + 1)) || 8790] as const
})()
const AUTH_ENABLED = (process.env.PANDA_AUTH ?? 'on').toLowerCase() !== 'off'
const STORAGE_DIR = join(DATA_DIR, 'storage')
const MAX_BODY = 8 * 1024 * 1024
const STORAGE_KEY = /^[A-Za-z0-9._-]{1,64}$/

try {
  mkdirSync(STORAGE_DIR, { recursive: true })
} catch (error) {
  // 常见于 Docker 自动创建的挂载目录归 root 所有，而容器以 PUID/PGID 运行
  console.error(`数据目录 ${DATA_DIR} 不可写（${(error as NodeJS.ErrnoException).code ?? error}）：请先在宿主机创建该目录并归属运行用户，例如 mkdir -p config && chown ${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 100} config`)
  process.exit(1)
}
const auth = new Auth(DATA_DIR, AUTH_ENABLED)

const playlists = new Map<string, string>()
const MAX_PLAYLISTS = 256

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
}

type Req = IncomingMessage & { pathname: string; query: URLSearchParams; ip: string }

function send(res: ServerResponse, status: number, body: string | Buffer = '', headers: Record<string, string> = {}) {
  if (res.headersSent) { res.destroy(); return }
  const payload = typeof body === 'string' ? Buffer.from(body) : body
  res.writeHead(status, { 'Content-Length': String(payload.length), ...headers })
  res.end(payload)
}

function sendJson(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) {
  send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
}

/** 响应头只能是 Latin-1：把非 ASCII 字符转成 \uXXXX 后再放进 X-Upstream-Headers。 */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
}

async function readRequestBody(req: IncomingMessage, limit = MAX_BODY): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw Object.assign(new Error('Payload too large'), { status: 413 })
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** 请求被浏览器中止（拖动进度、换源）时一并中止上游请求。 */
function abortOnClose(res: ServerResponse): AbortController {
  const controller = new AbortController()
  res.on('close', () => { if (!res.writableFinished) controller.abort() })
  return controller
}

function clientIp(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown'
}

function isSecure(req: IncomingMessage): boolean {
  return String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https'
}

/** 写请求必须同源：防止其他网页借浏览器里的登录状态操作 Panda（参照 AniNest）。 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin || origin === 'null') return !origin
  try {
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim()
    return new URL(origin).host === host
  } catch { return false }
}

// ---------- /__panda/* 协议 ----------

async function handleFetch(req: Req, res: ServerResponse) {
  let json: Record<string, unknown>
  try { json = JSON.parse((await readRequestBody(req)).toString('utf8')) as Record<string, unknown> }
  catch { return send(res, 400, 'Invalid JSON') }
  const url = typeof json.url === 'string' ? json.url : ''
  if (!isHttpUrl(url)) return send(res, 400, 'Invalid URL')
  const method = String(json.method ?? 'GET').toUpperCase()
  const timeoutMs = Math.min(45_000, Math.max(1000, Number(json.timeoutMs) || 8500))
  const followRedirects = json.followRedirects !== false
  const publicOnly = json.publicOnly === true
  const decompress = typeof json.decompress === 'string' ? json.decompress : 'auto'
  const bodyText = typeof json.body === 'string' ? json.body : undefined
  if (method !== 'GET' && method !== 'POST') return send(res, 400)
  if (publicOnly && bodyText && Buffer.byteLength(bodyText) > MAX_ROUTE_BYTES) return send(res, 400)

  const headers: Record<string, string> = {}
  const custom = json.headers && typeof json.headers === 'object' ? json.headers as Record<string, unknown> : {}
  for (const [key, value] of Object.entries(custom)) {
    if (typeof value !== 'string') continue
    if (publicOnly ? !isPlaybackHeader(key, value) : !/^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/.test(key) || /[\r\n]/.test(value)) continue
    headers[key] = value
  }
  if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept-encoding')) headers['Accept-Encoding'] = 'gzip, deflate, br'
  if (method === 'POST' && !Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
  }

  const abort = abortOnClose(res)
  try {
    const upstream = await openUpstream({
      url, method, headers, body: method === 'POST' ? Buffer.from(bodyText ?? '') : undefined,
      timeoutMs, followRedirects, publicOnly, signal: abort.signal,
    })
    const raw = await readBody(upstream.stream, publicOnly ? MAX_ROUTE_BYTES : 64 * 1024 * 1024)
    const { bytes, decoded } = decodeBody(raw, upstream.headers['content-encoding'] as string | undefined, publicOnly ? 'auto' : decompress)
    const lower: Record<string, string> = {}
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (value === undefined) continue
      if (decoded && (name === 'content-encoding' || name === 'content-length')) continue
      lower[name] = Array.isArray(value) ? value.join('; ') : String(value)
    }
    send(res, 200, bytes, {
      'Content-Type': 'application/octet-stream',
      'X-Upstream-Status': String(upstream.status),
      'X-Upstream-Url': upstream.url,
      'X-Upstream-Headers': asciiJson(lower),
      'Cache-Control': 'no-store',
    })
  } catch (error) {
    if (abort.signal.aborted) return
    send(res, 200, (error as Error).message || 'Network request failed', {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Upstream-Status': '0',
      'X-Upstream-Url': url,
      'Cache-Control': 'no-store',
    })
  }
}

async function handleImage(req: Req, res: ServerResponse) {
  const rawUrl = decodeBase64Url(req.query.get('u') ?? '')
  if (!isHttpUrl(rawUrl)) return send(res, 400, 'Invalid image URL')
  const abort = abortOnClose(res)
  try {
    const upstream = await openUpstream({
      url: rawUrl, timeoutMs: 30_000, signal: abort.signal,
      headers: { Referer: 'https://movie.douban.com/', 'User-Agent': MOBILE_UA, Accept: 'image/webp,image/apng,image/*,*/*;q=0.8' },
    })
    const bytes = await readBody(upstream.stream, 20 * 1024 * 1024)
    send(res, upstream.status, bytes, {
      'Content-Type': String(upstream.headers['content-type'] ?? 'image/jpeg'),
      'Cache-Control': upstream.status === 200 ? 'private, max-age=86400' : 'no-store',
    })
  } catch {
    if (!abort.signal.aborted) send(res, 502, 'Bad Gateway')
  }
}

const CLOSED_RANGE = /^bytes=(\d+)-(\d+)$/

async function handleSegment(req: Req, res: ServerResponse) {
  const rawUrl = decodeBase64Url(req.query.get('u') ?? '')
  const publicOnly = req.query.get('public') === '1'
  if (!isHttpUrl(rawUrl)) return send(res, 400, 'Invalid segment URL')
  const headers: Record<string, string> = { 'User-Agent': MOBILE_UA }
  const printable = (value: string) => value.length >= 1 && value.length <= 1024 && /^[ -~]+$/.test(value)
  const referer = req.query.get('r') ? decodeBase64Url(req.query.get('r')!) : ''
  if (referer && printable(referer)) headers.Referer = referer
  if (publicOnly) {
    const agent = req.query.get('a') ? decodeBase64Url(req.query.get('a')!) : ''
    if (printable(agent)) headers['User-Agent'] = agent
    const accept = req.query.get('accept') ? decodeBase64Url(req.query.get('accept')!) : ''
    if (printable(accept)) headers.Accept = accept
  }
  const encoded = req.query.get('h')
  if (encoded) {
    try {
      const custom = JSON.parse(decodeBase64Url(encoded)) as Record<string, unknown>
      for (const [key, value] of Object.entries(custom).slice(0, 64)) {
        if (typeof value === 'string' && isPlaybackHeader(key, value)) headers[key] = value
      }
    } catch { /* 忽略格式不对的自定义请求头 */ }
  }
  const range = typeof req.headers.range === 'string' ? req.headers.range : undefined
  if (range) headers.Range = range

  const abort = abortOnClose(res)
  try {
    const upstream = await openUpstream({ url: rawUrl, method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, publicOnly, timeoutMs: publicOnly ? 30_000 : undefined, signal: abort.signal })
    const type = String(upstream.headers['content-type'] ?? '')
    if (publicOnly && ((upstream.status >= 300 && upstream.status < 400) || /mpegurl/i.test(type))) {
      upstream.stream.resume()
      return send(res, 502, 'Upstream segment error')
    }
    const total = Number(upstream.headers['content-length'] ?? -1)
    // 上游忽略 Range 直接回 200 时，自己截出浏览器要的那一段（Safari 播 MP4 必须拿到 206）
    let slice: [number, number] | undefined
    const match = range && upstream.status === 200 && !upstream.headers['content-encoding'] ? CLOSED_RANGE.exec(range) : null
    if (match) {
      const start = Number(match[1])
      const end = Number(match[2])
      if (end >= start && (total < 0 || end < total)) slice = [start, end]
    }
    const out: Record<string, string> = {
      'Content-Type': type || 'video/mp2t',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    }
    if (upstream.headers['content-range']) out['Content-Range'] = String(upstream.headers['content-range'])
    if (slice) out['Content-Range'] = `bytes ${slice[0]}-${slice[1]}/${total >= 0 ? total : '*'}`
    const length = slice ? slice[1] - slice[0] + 1 : total
    if (length >= 0) out['Content-Length'] = String(length)
    if (upstream.headers['content-encoding']) out['Content-Encoding'] = String(upstream.headers['content-encoding'])
    res.writeHead(slice ? 206 : upstream.status, out)
    if (req.method === 'HEAD') { upstream.stream.resume(); res.end(); return }
    if (!slice) { await pipeline(upstream.stream, res); return }
    let skip = slice[0]
    let remaining = length
    for await (const chunk of upstream.stream) {
      let buf = chunk as Buffer
      if (skip > 0) {
        if (buf.length <= skip) { skip -= buf.length; continue }
        buf = buf.subarray(skip)
        skip = 0
      }
      if (buf.length > remaining) buf = buf.subarray(0, remaining)
      remaining -= buf.length
      if (!res.write(buf)) await new Promise(r => res.once('drain', r))
      if (remaining <= 0) break
    }
    upstream.stream.destroy()
    res.end()
  } catch {
    if (abort.signal.aborted) return
    if (res.headersSent) res.destroy()
    else send(res, 502, 'Upstream segment error')
  }
}

async function handlePlaylistRegister(req: Req, res: ServerResponse) {
  const text = (await readRequestBody(req)).toString('utf8')
  if (!text) return send(res, 400, 'Empty playlist')
  const id = randomUUID()
  playlists.set(id, text)
  while (playlists.size > MAX_PLAYLISTS) playlists.delete(playlists.keys().next().value!)
  sendJson(res, 200, { id })
}

function handlePlaylistGet(req: Req, res: ServerResponse) {
  const tail = req.pathname.slice('/__panda/playlist/'.length)
  const slash = tail.indexOf('/')
  if (slash <= 0 || !auth.isValidKey(tail.slice(0, slash))) return send(res, 401, 'Unauthorized')
  const id = decodeURIComponent(tail.slice(slash + 1)).replace(/\.m3u8$/, '')
  const text = playlists.get(id)
  if (text === undefined) return send(res, 404, 'Not Found')
  send(res, 200, text, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8', 'Cache-Control': 'no-store' })
}

async function handleStorage(req: Req, res: ServerResponse) {
  let key: string
  try { key = decodeURIComponent(req.pathname.slice('/__panda/storage/'.length)) } catch { return send(res, 400, 'Invalid key') }
  if (!STORAGE_KEY.test(key) || key.includes('..')) return send(res, 400, 'Invalid key')
  const target = join(STORAGE_DIR, `${key}.json`)
  if (req.method === 'GET') {
    try {
      const contents = await fs.readFile(target)
      return send(res, 200, contents, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    } catch (error) {
      return send(res, (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500)
    }
  }
  if (req.method === 'PUT') {
    const body = await readRequestBody(req)
    const tmp = join(STORAGE_DIR, `.${key}.${randomUUID()}.tmp`)
    try {
      const handle = await fs.open(tmp, 'w')
      try { await handle.writeFile(body); await handle.sync() } finally { await handle.close() }
      await fs.rename(tmp, target)
      return send(res, 204)
    } catch {
      await fs.rm(tmp, { force: true })
      return send(res, 500, 'Write failed')
    }
  }
  send(res, 405, 'Method Not Allowed')
}

// ---------- 静态文件 ----------

function serveStatic(req: Req, res: ServerResponse, pathname = req.pathname) {
  let rel: string
  try { rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname) } catch { return send(res, 400) }
  if (rel.includes('\0') || rel.includes('\\')) return send(res, 403, 'Forbidden')
  const file = normalize(join(WEB_DIR, rel))
  if (file !== WEB_DIR && !file.startsWith(WEB_DIR + sep)) return send(res, 403, 'Forbidden')
  let size: number
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return send(res, 404, 'Not Found')
    size = stat.size
  } catch { return send(res, 404, 'Not Found') }
  const immutable = rel.startsWith('/assets/')
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': String(size),
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(rel === '/index.html' ? { 'X-Frame-Options': 'SAMEORIGIN' } : {}),
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// ---------- 路由 ----------

const PUBLIC_PATHS = new Set(['/login', '/api/health', '/api/auth/setup', '/api/auth/login', '/api/auth/logout', '/apple-touch-icon.png', '/favicon.ico'])

async function route(req: Req, res: ServerResponse) {
  const { pathname, method } = req
  if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(req)) return send(res, 403, 'Cross-origin request rejected')

  if (pathname === '/api/health') return sendJson(res, 200, { status: 'ok', version: VERSION })
  if (pathname === '/apple-touch-icon.png' || pathname === '/favicon.ico') {
    return serveStatic(req, res, '/apple-touch-icon.png')
  }

  if (pathname === '/login') {
    if (!auth.enabled || auth.sessionKey(req.headers.cookie)) return send(res, 302, '', { Location: '/' })
    return send(res, 200, loginPage(!auth.hasPassword()), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' })
  }
  if ((pathname === '/api/auth/setup' || pathname === '/api/auth/login') && method === 'POST') {
    if (!auth.enabled) return sendJson(res, 400, { error: '未启用访问密码' })
    const wait = auth.locked(req.ip)
    if (wait) return sendJson(res, 429, { error: `尝试次数过多，请 ${Math.ceil(wait / 60_000)} 分钟后再试` })
    let password = ''
    try { password = String((JSON.parse((await readRequestBody(req, 4096)).toString('utf8')) as { password?: unknown }).password ?? '') }
    catch { return sendJson(res, 400, { error: '请求格式不对' }) }
    if (pathname === '/api/auth/setup') {
      if (password.length < 6 || password.length > 256) return sendJson(res, 400, { error: '密码至少 6 位' })
      if (!auth.setup(password)) return sendJson(res, 409, { error: '已经设置过密码，请刷新页面登录' })
    } else if (!auth.verify(password, req.ip)) {
      const locked = auth.locked(req.ip)
      return sendJson(res, 401, { error: locked ? '尝试次数过多，已锁定 15 分钟' : '密码不对' })
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.cookie(auth.createSession(), isSecure(req)) })
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    auth.destroySession(req.headers.cookie)
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() })
  }

  const sessionKey = auth.sessionKey(req.headers.cookie)
  const headerKey = typeof req.headers['x-panda-token'] === 'string' ? req.headers['x-panda-token'] : undefined
  const authorized = Boolean(sessionKey) || auth.isValidKey(headerKey)

  if (pathname === '/__panda/config.json' && method === 'GET') {
    if (!sessionKey) return sendJson(res, 401, { error: 'login required' })
    return sendJson(res, 200, { token: sessionKey, version: VERSION, arch: 'web', web: true })
  }
  // 媒体、图片地址里带令牌：Safari 原生 HLS、AirPlay 取分片时也能通过
  if (pathname.startsWith('/__panda/img/') && method === 'GET') {
    if (!auth.isValidKey(pathname.slice('/__panda/img/'.length))) return send(res, 401, 'Unauthorized')
    return handleImage(req, res)
  }
  if (pathname.startsWith('/__panda/seg/') && (method === 'GET' || method === 'HEAD')) {
    if (!auth.isValidKey(pathname.slice('/__panda/seg/'.length))) return send(res, 401, 'Unauthorized')
    return handleSegment(req, res)
  }
  if (pathname.startsWith('/__panda/playlist/') && method === 'GET') return handlePlaylistGet(req, res)

  if (pathname.startsWith('/__panda/')) {
    if (!authorized) return send(res, 401, 'Unauthorized')
    if (pathname === '/__panda/fetch' && method === 'POST') return handleFetch(req, res)
    if (pathname === '/__panda/playlist' && method === 'POST') return handlePlaylistRegister(req, res)
    if (pathname.startsWith('/__panda/storage/')) return handleStorage(req, res)
    if (pathname.startsWith('/__panda/native/') && method === 'POST') { await readRequestBody(req, 65_536); return send(res, 204) }
    if (pathname.startsWith('/__panda/spider/')) return sendJson(res, 501, { error: '网页版不支持 TVBox 原生插件，请使用 Android 客户端' })
    if (pathname.startsWith('/__panda/update/')) return sendJson(res, 501, { status: 'unsupported' })
    return send(res, 404, 'Not Found')
  }

  if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method Not Allowed')
  if (!sessionKey && !PUBLIC_PATHS.has(pathname)) {
    if (pathname === '/' || pathname.endsWith('.html')) return send(res, 302, '', { Location: '/login', 'Cache-Control': 'no-store' })
    return send(res, 401, 'Unauthorized')
  }
  serveStatic(req, res)
}

const server = http.createServer((incoming, res) => {
  const req = incoming as Req
  const url = new URL(incoming.url ?? '/', 'http://localhost')
  req.pathname = url.pathname
  req.query = url.searchParams
  req.ip = clientIp(incoming)
  res.on('error', () => {})
  route(req, res).catch(error => {
    const status = (error as { status?: number }).status ?? 500
    if (!res.headersSent) send(res, status, status === 413 ? 'Payload Too Large' : 'Internal Server Error')
    else res.destroy()
  })
})
server.keepAliveTimeout = 65_000
server.requestTimeout = 0 // 视频分片可能传很久，由上游超时与客户端中止来结束
server.listen(BIND_PORT, BIND_HOST, () => {
  console.log(`Panda ${VERSION} 服务端版已启动：http://${BIND_HOST}:${BIND_PORT}`)
  console.log(`网页文件：${WEB_DIR}；数据目录：${DATA_DIR}；访问控制：${AUTH_ENABLED ? '开启' : '关闭（PANDA_AUTH=off）'}`)
  if (AUTH_ENABLED && !auth.hasPassword()) console.log('尚未设置访问密码：首次打开网页时设置')
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    server.closeAllConnections()
    process.exit(0)
  })
}
