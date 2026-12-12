// 服务端版访问控制（参照 AniNest）：首次打开网页设置访问密码（只存 scrypt 哈希），登录后发 30 天会话 Cookie；
// 同一 IP 连续失败 5 次锁定 15 分钟。前端还沿用 App 壳的 X-Panda-Token / 路径令牌协议，令牌与会话一一对应。
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SESSION_DAYS = 30
const MAX_FAILURES = 5
const LOCK_MS = 15 * 60_000
export const SESSION_COOKIE = 'panda_session'

interface PasswordRecord { salt: string; hash: string }
interface Session { key: string; expires: number }

function writeJsonAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 })
  renameSync(tmp, file)
}

function readJson<T>(file: string): T | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return undefined }
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex')
}

export class Auth {
  readonly enabled: boolean
  private readonly passwordFile: string
  private readonly sessionFile: string
  private sessions: Record<string, Session>
  private readonly byKey = new Map<string, string>()
  private readonly failures = new Map<string, { count: number; until: number }>()
  /** 关闭内置访问控制时所有请求共用的令牌（每次启动随机） */
  private readonly openKey = randomBytes(24).toString('hex')

  constructor(dataDir: string, enabled: boolean) {
    this.enabled = enabled
    this.passwordFile = join(dataDir, 'auth', 'password.json')
    this.sessionFile = join(dataDir, 'auth', 'sessions.json')
    this.sessions = readJson<Record<string, Session>>(this.sessionFile) ?? {}
    this.prune()
  }

  hasPassword(): boolean {
    return existsSync(this.passwordFile)
  }

  private prune() {
    const now = Date.now()
    this.byKey.clear()
    for (const [id, session] of Object.entries(this.sessions)) {
      if (session.expires <= now) delete this.sessions[id]
      else this.byKey.set(session.key, id)
    }
  }

  private persist() {
    this.prune()
    writeJsonAtomic(this.sessionFile, this.sessions)
  }

  /** 返回 Cookie 对应的令牌；未登录返回 undefined。 */
  sessionKey(cookieHeader: string | undefined): string | undefined {
    if (!this.enabled) return this.openKey
    const id = parseCookies(cookieHeader)[SESSION_COOKIE]
    const session = id ? this.sessions[id] : undefined
    if (!session || session.expires <= Date.now()) return undefined
    return session.key
  }

  isValidKey(key: string | undefined): boolean {
    if (!key) return false
    if (!this.enabled) return key === this.openKey
    const id = this.byKey.get(key)
    return Boolean(id && this.sessions[id] && this.sessions[id].expires > Date.now())
  }

  locked(ip: string): number {
    const entry = this.failures.get(ip)
    return entry && entry.until > Date.now() ? entry.until - Date.now() : 0
  }

  private fail(ip: string) {
    const entry = this.failures.get(ip) ?? { count: 0, until: 0 }
    entry.count += 1
    if (entry.count >= MAX_FAILURES) {
      entry.until = Date.now() + LOCK_MS
      entry.count = 0
    }
    this.failures.set(ip, entry)
  }

  /** 首次设置密码：以独占方式创建文件，两个设备同时提交时只有先到的生效。 */
  setup(password: string): boolean {
    const salt = randomBytes(16).toString('hex')
    const record: PasswordRecord = { salt, hash: hashPassword(password, salt) }
    mkdirSync(dirname(this.passwordFile), { recursive: true })
    try {
      writeFileSync(this.passwordFile, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
  }

  verify(password: string, ip: string): boolean {
    const record = readJson<PasswordRecord>(this.passwordFile)
    if (!record) return false
    const expected = Buffer.from(record.hash, 'hex')
    const actual = Buffer.from(hashPassword(password, record.salt), 'hex')
    const ok = expected.length === actual.length && timingSafeEqual(expected, actual)
    if (ok) this.failures.delete(ip)
    else this.fail(ip)
    return ok
  }

  createSession(): string {
    const id = randomBytes(32).toString('hex')
    this.sessions[id] = { key: randomBytes(24).toString('hex'), expires: Date.now() + SESSION_DAYS * 86_400_000 }
    this.persist()
    return id
  }

  destroySession(cookieHeader: string | undefined) {
    const id = parseCookies(cookieHeader)[SESSION_COOKIE]
    if (id && this.sessions[id]) {
      delete this.sessions[id]
      this.persist()
    }
  }

  cookie(id: string, secure: boolean): string {
    return `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}${secure ? '; Secure' : ''}`
  }

  clearCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const raw = part.slice(eq + 1).trim()
    try { out[part.slice(0, eq).trim()] = decodeURIComponent(raw) } catch { out[part.slice(0, eq).trim()] = raw }
  }
  return out
}
