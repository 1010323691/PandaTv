// 服务端版对外请求：等价于安卓 / iOS 壳里 OkHttp、URLSession 的那层，供 /__panda/fetch、img、seg 使用。
// 用 node:http(s) 而不是全局 fetch：要自己控制 DNS 解析（publicOnly 只许公网地址）、手动跟随重定向、流式转发分片。
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import zlib from 'node:zlib'

export const MAX_ROUTE_BYTES = 2 * 1024 * 1024
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const LOCAL_SUFFIX = /(?:^|\.)(localhost|local|internal|home|lan|test|invalid|onion)$/i
const HEADER_NAME = /^[!#$%&'*+.^_`|~a-z0-9-]+$/
const BLOCKED_HEADER = /^(host$|connection$|content-length$|transfer-encoding$|proxy-|x-panda-|x-forwarded-|x-real-ip$|forwarded$|keep-alive$|te$|trailer$|upgrade$)/

export const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

export function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw)
}

/** 与安卓 isPlaybackHeader 一致：只放行可打印 ASCII、非逐跳的请求头。 */
export function isPlaybackHeader(key: string, value: string): boolean {
  const name = key.toLowerCase()
  const limit = name === 'cookie' || name === 'authorization' ? 16_384 : 1024
  return HEADER_NAME.test(name) && !BLOCKED_HEADER.test(name) && value.length >= 1 && value.length <= limit && /^[ -~]+$/.test(value)
}

function ipv4Public(parts: number[], allowFakeIp: boolean): boolean {
  const [a, b] = parts
  return a >= 1 && a <= 223 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && b === 168) && (allowFakeIp || !(a === 198 && (b === 18 || b === 19)))
}

function expandIpv6(address: string): number[] | undefined {
  let text = address.toLowerCase().split('%')[0]
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (v4) {
    const p = v4[1].split('.').map(Number)
    text = text.slice(0, -v4[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16)
  }
  const [head, tail] = text.split('::')
  const h = head ? head.split(':') : []
  const t = tail !== undefined && tail ? tail.split(':') : []
  const fill = tail !== undefined ? 8 - h.length - t.length : 0
  const groups = [...h, ...Array<string>(Math.max(0, fill)).fill('0'), ...t]
  if (groups.length !== 8) return undefined
  const bytes: number[] = []
  for (const g of groups) {
    const n = parseInt(g || '0', 16)
    bytes.push((n >> 8) & 0xff, n & 0xff)
  }
  return bytes
}

/** 与安卓 isPublicAddress 一致。allowFakeIp：域名解析到 198.18/15（Clash 等 fake-ip）时放行。 */
export function isPublicAddress(address: string, allowFakeIp = false): boolean {
  const family = isIP(address)
  if (family === 4) return ipv4Public(address.split('.').map(Number), allowFakeIp)
  if (family !== 6) return false
  const bytes = expandIpv6(address)
  if (!bytes) return false
  const [a, b, c, d] = bytes
  const v4Mapped = bytes.slice(0, 10).every(x => x === 0) && bytes[10] === 0xff && bytes[11] === 0xff
  const nat64 = a === 0 && b === 0x64 && c === 0xff && d === 0x9b && bytes.slice(4, 12).every(x => x === 0)
  if (v4Mapped || nat64) return ipv4Public(bytes.slice(12, 16), allowFakeIp)
  return a >= 0x20 && a <= 0x3f && !(a === 0x20 && b === 2) && !(a === 0x20 && b === 1 && ((c === 0x0d && d === 0xb8) || (c === 0 && d === 0)))
}

export function isPublicRouteUrl(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (url.username || url.password || url.href.length > 4096 || LOCAL_SUFFIX.test(host) || (!host.includes('.') && !host.includes(':'))) return false
  if (isIP(host)) return isPublicAddress(host, false)
  return true
}

/** publicOnly 用的 DNS：任一解析结果不是公网地址就拒绝，防止借代理访问内网。 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0)
    const list = addresses as LookupAddress[]
    const allowFakeIp = !isIP(hostname)
    if (!list.length || list.some(entry => !isPublicAddress(entry.address, allowFakeIp))) {
      return callback(Object.assign(new Error('Non-public upstream address'), { code: 'ENOTFOUND' }), '', 0)
    }
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list)
    callback(null, list[0].address, list[0].family)
  })
}

const agents = {
  http: new http.Agent({ keepAlive: true, maxSockets: 64 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 64 }),
  publicHttp: new http.Agent({ keepAlive: true, maxSockets: 64, lookup: publicLookup }),
  publicHttps: new https.Agent({ keepAlive: true, maxSockets: 64, lookup: publicLookup }),
}

export interface UpstreamRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: Buffer
  timeoutMs?: number
  followRedirects?: boolean
  publicOnly?: boolean
  signal?: AbortSignal
}

export interface UpstreamResponse {
  status: number
  url: string
  headers: IncomingMessage['headers']
  stream: IncomingMessage
}

function once(req: UpstreamRequest, url: URL, deadline: number | undefined): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:'
    const agent = req.publicOnly ? (secure ? agents.publicHttps : agents.publicHttp) : (secure ? agents.https : agents.http)
    const remaining = deadline === undefined ? 30_000 : deadline - Date.now()
    if (remaining <= 0) return reject(new Error('Upstream request timed out'))
    const headers: Record<string, string> = { ...req.headers }
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'user-agent')) headers['User-Agent'] = MOBILE_UA
    if (req.body && req.body.length) headers['Content-Length'] = String(req.body.length)
    const request = (secure ? https : http).request(url, {
      method: req.method ?? 'GET',
      headers,
      agent,
      signal: req.signal,
    }, response => {
      // 没有总时限的请求（视频分片）收到响应头后不再按空闲超时断开：播放暂停时浏览器会暂停读取
      if (deadline === undefined) request.setTimeout(0)
      resolve(response)
    })
    request.setTimeout(remaining, () => request.destroy(new Error('Upstream request timed out')))
    request.on('error', reject)
    request.end(req.body)
  })
}

/** 发请求并按需手动跟随重定向（最多 6 次）；跨源时去掉 Cookie / Authorization。 */
export async function openUpstream(req: UpstreamRequest): Promise<UpstreamResponse> {
  const deadline = req.timeoutMs ? Date.now() + req.timeoutMs : undefined
  let url = new URL(req.url)
  let method = (req.method ?? 'GET').toUpperCase()
  let body = req.body
  let headers = { ...(req.headers ?? {}) }
  for (let hop = 0; hop < 7; hop++) {
    if (req.publicOnly && !isPublicRouteUrl(url)) throw new Error('Non-public upstream URL')
    const response = await once({ ...req, method, body, headers }, url, deadline)
    const status = response.statusCode ?? 0
    const location = response.headers.location
    if (req.followRedirects === false || !REDIRECTS.has(status) || !location) {
      return { status, url: url.href, headers: response.headers, stream: response }
    }
    response.resume()
    const next = new URL(location, url)
    if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new Error('Invalid upstream redirect')
    if (next.origin !== url.origin) {
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(cookie|authorization)$/i.test(k)))
    }
    if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
      method = 'GET'
      body = undefined
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^content-type$/i.test(k)))
    }
    url = next
  }
  throw new Error('Too many upstream redirects')
}

export async function readBody(stream: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += (chunk as Buffer).length
    if (size > limit) {
      stream.destroy()
      throw new Error('Upstream response too large')
    }
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** OkHttp 会透明解 gzip；这里同样按 Content-Encoding 解压，返回解压后的字节与是否已解压。 */
export function decodeBody(bytes: Buffer, encoding: string | undefined, decompress: string): { bytes: Buffer; decoded: boolean } {
  const kind = (encoding ?? '').trim().toLowerCase()
  try {
    if (kind === 'gzip' || kind === 'x-gzip') return { bytes: zlib.gunzipSync(bytes), decoded: true }
    if (kind === 'deflate') {
      try { return { bytes: zlib.inflateSync(bytes), decoded: true } } catch { return { bytes: zlib.inflateRawSync(bytes), decoded: true } }
    }
    if (kind === 'br' || (decompress === 'br' && bytes.length)) return { bytes: zlib.brotliDecompressSync(bytes), decoded: true }
  } catch {
    /* 解压失败按原样返回，交给前端判断 */
  }
  return { bytes, decoded: false }
}

export function decodeBase64Url(input: string): string {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}
