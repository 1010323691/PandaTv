import type { AppNotice, PandaBridge, UpdateDownloadProgress, WindowState } from '../shared/api'
import { mobileCast } from './casting'
import { mobileCustomRoutes } from './custom-routes'
import { MobileDoubanService } from './douban'
import { loadNativeConfig, nativeAction, onBrowserFullscreenExit } from './native-bridge'
import { MobilePlaybackService } from './playback'
import { createMobileUpdater } from './updates'
import { mobileUserStore } from './user-store'

export async function installMobileBridge(): Promise<PandaBridge> {
  const cfg = await loadNativeConfig()
  const douban = new MobileDoubanService()
  const routes = mobileCustomRoutes()
  const playback = new MobilePlaybackService(douban, routes)
  let danmu: Promise<InstanceType<typeof import('../main/danmu/service').DanmuService>> | undefined
  const danmuStarts = new Map<string, symbol>()
  const updater = createMobileUpdater()

  const windowListeners = new Set<(state: WindowState) => void>()
  const noticeListeners = new Set<(notice: AppNotice) => void>()
  const progressListeners = new Set<(progress: UpdateDownloadProgress) => void>()
  const beforeCloseListeners = new Set<() => void | Promise<void>>()

  let windowState: WindowState = { maximized: false, fullscreen: false }
  let fullscreenRequest = Promise.resolve()
  let appliedFullscreen = false
  let fullscreenGeneration = 0

  // 服务端版 iPhone 浏览器（手机布局、触屏，不含 iPad 与电脑）：全屏时屏幕还是竖的，就把整页转成横屏（见 mobile.css）
  const rotatablePhone = Boolean(cfg.web) && cfg.platform === 'ios' && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  const applyForcedLandscape = () => {
    if (!rotatablePhone) return
    const portraitPhone = window.innerHeight > window.innerWidth && window.innerWidth < 600
    const root = document.documentElement
    const enabled = windowState.fullscreen && portraitPhone
    if (enabled) {
      // 用实测的窗口尺寸：添加到主屏幕后打开时，iOS 的 100vh / 100dvh 会少算状态栏高度，转过来画面会偏向一侧
      root.style.setProperty('--force-landscape-w', `${window.innerHeight}px`)
      root.style.setProperty('--force-landscape-h', `${window.innerWidth}px`)
      // 添加到主屏幕后状态栏不透明，页面从状态栏下方开始，状态栏高度 = 屏幕高度 - 窗口高度。
      // 画面区域在屏幕底部那端（旋转后的右侧）让出同样高度，画面中心才落在整块屏幕的中心
      const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true ||
        matchMedia('(display-mode: standalone)').matches
      const statusBar = standalone ? Math.min(80, Math.max(0, screen.height - window.innerHeight)) : 0
      root.style.setProperty('--force-landscape-offset', `${statusBar}px`)
    }
    root.toggleAttribute('data-force-landscape', enabled)
  }
  if (rotatablePhone) {
    window.addEventListener('resize', applyForcedLandscape)
    window.addEventListener('orientationchange', applyForcedLandscape)
  }

  const emitWindowState = () => {
    applyForcedLandscape()
    for (const listener of windowListeners) listener({ ...windowState })
  }

  const flushBeforeClose = () => {
    for (const listener of beforeCloseListeners) {
      try { void listener() } catch { /* ignore */ }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushBeforeClose()
    })
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushBeforeClose)
  }
  if (cfg.web) {
    onBrowserFullscreenExit(() => {
      if (!windowState.fullscreen) return
      ++fullscreenGeneration
      windowState = { ...windowState, fullscreen: false }
      appliedFullscreen = false
      emitWindowState()
    })
  }

  const bridge: PandaBridge = {
    cast: mobileCast(cfg),
    routes: {
      get: () => routes.get(),
      config: id => routes.config(id),
      builtInSources: () => playback.builtInSources(),
      add: (name, input) => routes.add(name, input),
      edit: (id, name, input) => routes.edit(id, name, input),
      setEnabled: (id, enabled) => routes.setEnabled(id, enabled),
      selectChild: (id, childUrl) => routes.selectChild(id, childUrl),
      remove: id => routes.remove(id),
      ...(cfg.platform === 'android' ? {
        plugins: (id: string) => routes.plugins(id),
        approvePlugin: (id: string, review: Parameters<typeof routes.approvePlugin>[1]) => routes.approvePlugin(id, review),
      } : {}),
    },
    data: {
      home: () => douban.home(),
      filters: type => douban.filters(type),
      channel: (type, query, cursor) => douban.channel(type, query, cursor),
      detail: id => douban.detail(id),
      subject: id => douban.subject(id),
      related: id => douban.related(id),
      byIds: ids => douban.byIds(ids),
      libraryPage: (ids, cursor, request, cachedOnly) => douban.libraryPage(ids, cursor, request, cachedOnly),
      cancelLibrary: async request => { douban.cancelLibrary(request) },
      search: q => douban.search(q),
      searchResults: q => douban.searchResults(q),
      suggest: q => douban.suggest(q),
      titleHints: q => douban.titleHints(q),
      hotSearches: () => douban.hotSearches(),
      person: id => douban.person(id),
      personWorks: (id, cursor) => douban.personWorks(id, cursor),
      availability: (id, episode, key) => playback.availability(id, episode, key),
      playback: (id, episode, quality, episodeKey) => playback.playback(id, episode, quality, episodeKey),
      retryPlayback: (id, episode, quality) => playback.retryPlayback(id, episode, quality),
      sources: (id, episode, episodeKey) => playback.sources(id, episode, episodeKey),
      playbackRules: () => playback.playbackRules(),
      prepareSwitch: (id, episode, options) => playback.prepareSwitch(id, episode, options),
      acceptSwitch: (id, episode, selectionId, episodeKey) => playback.acceptSwitch(id, episode, selectionId, episodeKey),
      align: input => playback.align(input),
      playbackFrom: (id, episode, source, quality) => playback.playbackFrom(id, episode, source, quality),
      onHome: listener => douban.onHome(listener),
      onCatalogueUpdate: listener => playback.onCatalogueUpdate(listener),
    },
    sources: {
      health: () => playback.health(),
      observe: (sourceKey, playSeconds, stallSeconds) => playback.observe(sourceKey, playSeconds, stallSeconds),
    },
    danmu: {
      fetch: async input => {
        const requestKey = input.requestKey ?? 'player'
        const start = Symbol()
        danmuStarts.set(requestKey, start)
        danmu ??= import('../main/danmu/service').then(({ DanmuService }) => new DanmuService()).catch(error => {
          danmu = undefined
          throw error
        })
        const checkCurrent = () => {
          if (danmuStarts.get(requestKey) !== start) throw new DOMException('Danmu request cancelled', 'AbortError')
        }
        try {
          const service = await danmu
          checkCurrent()
          service.cancel(requestKey)
          const subject = await douban.subject(input.id)
          checkCurrent()
          const meta = douban.getMetadata(input.id)
          return service.fetch({
            workId: input.id,
            title: subject.title,
            originalTitle: subject.originalTitle,
            aliases: meta?.aliases,
            year: subject.year,
            type: subject.type,
            episode: input.episode,
            episodeTitle: input.episodeTitle,
            keyword: input.keyword,
            platform: input.platform,
            candidateId: input.candidateId,
            requestKey,
          })
        } finally {
          if (danmuStarts.get(requestKey) === start) danmuStarts.delete(requestKey)
        }
      },
      cancel: async (requestKey = 'player') => {
        danmuStarts.delete(requestKey)
        const service = await danmu?.catch(() => undefined)
        service?.cancel(requestKey)
      },
    },
    user: mobileUserStore(),
    window: {
      minimize: async () => {},
      maximize: async () => {},
      close: async () => {},
      fullscreen: value => {
        if (windowState.fullscreen === value) return fullscreenRequest
        const generation = ++fullscreenGeneration
        windowState = { ...windowState, fullscreen: value }
        fullscreenRequest = fullscreenRequest.catch(() => {}).then(async () => {
          await nativeAction('fullscreen', { enabled: value })
          appliedFullscreen = value
        }).catch(error => {
          if (generation === fullscreenGeneration) {
            windowState = { ...windowState, fullscreen: appliedFullscreen }
            emitWindowState()
          }
          throw error
        })
        emitWindowState()
        return fullscreenRequest
      },
      getState: async () => ({ ...windowState }),
      subscribe: listener => {
        windowListeners.add(listener)
        return () => { windowListeners.delete(listener) }
      },
    },
    app: {
      platform: cfg.platform,
      info: async () => ({ version: cfg.version, platform: cfg.platform, arch: cfg.arch }),
      checkUpdate: () => updater.checkUpdate(),
      downloadUpdate: () => updater.downloadUpdate(progress => {
        for (const listener of progressListeners) listener(progress)
      }),
      installUpdate: () => updater.installUpdate(notice => {
        for (const listener of noticeListeners) listener(notice)
      }),
      onUpdateProgress: listener => {
        progressListeners.add(listener)
        return () => { progressListeners.delete(listener) }
      },
      openReleases: () => updater.openReleases(),
      subscribe: listener => {
        noticeListeners.add(listener)
        return () => { noticeListeners.delete(listener) }
      },
      onBeforeClose: listener => {
        beforeCloseListeners.add(listener)
        return () => { beforeCloseListeners.delete(listener) }
      },
    },
  }

  window.panda = bridge
  return bridge
}
