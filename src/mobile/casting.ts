import type { CastDevice, CastSession, MobileCast } from '../shared/api'
import type { NativeHostConfig } from './native-bridge'

export function mobileCast(cfg: NativeHostConfig): MobileCast | undefined {
  // 服务端版没有 App 壳：iPhone / iPad 用 Safari 播放器自带的隔空播放按钮
  if (!cfg.token || cfg.web) return undefined

  const request = async <T>(action: string, payload: object, keepalive = false): Promise<T> => {
    const response = await fetch(`${cfg.origin}/__panda/cast/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Panda-Token': cfg.token },
      body: JSON.stringify(payload),
      keepalive,
    })
    if (!response.ok) throw new Error('Cast request failed')
    return await response.json() as T
  }

  if (cfg.platform === 'android') return {
    kind: 'dlna',
    discover: async () => (await request<{ devices: CastDevice[] }>('discover', {})).devices,
    start: input => request<CastSession>('start', input),
    control: (id, action) => request<CastSession>(action, { id }, action === 'stop'),
  }

  return {
    kind: 'airplay',
    prepare: input => request<{ id: string; url: string }>('prepare', input),
    stop: async id => { await request('stop', { id }, true) },
  }
}
