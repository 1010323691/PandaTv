import { useEffect, useRef, type RefObject } from 'react'
import type { DanmuTuple } from '../shared/api'
import { DanmuEngine, type DanmuAvoidBand, type DanmuRenderOptions } from './danmu-engine'
import { localRect } from './rotation'

interface DanmuOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>
  comments?: readonly DanmuTuple[]
  enabled: boolean
  options: DanmuRenderOptions
  mobile: boolean
  mini: boolean
  avoidNotice?: boolean
}

interface DanmuViewport {
  width: number
  height: number
  topControls: number
  bottomControls: number
  safeTop: number
  safeBottom: number
  avoidBand?: DanmuAvoidBand
}

const emptyViewport: DanmuViewport = { width: 0, height: 0, topControls: 0, bottomControls: 0, safeTop: 0, safeBottom: 0 }
const emptyComments: readonly DanmuTuple[] = []

function renderOptions(options: DanmuRenderOptions, viewport: DanmuViewport, mobile: boolean, mini: boolean): DanmuRenderOptions {
  const base = viewport.avoidBand ? { ...options, avoidBand: viewport.avoidBand } : options
  if (!mobile) return base
  const fontSize = Math.round(options.fontSize * Math.max(0.75, Math.min(1, viewport.width / 720)))
  if (!mini) {
    return { ...base, fontSize, topPadding: viewport.safeTop + 6, bottomPadding: Math.max(6, viewport.safeBottom) }
  }
  const padding = 8
  return { ...base, fontSize, topPadding: viewport.topControls + padding, bottomPadding: viewport.bottomControls + padding }
}

/**
 * Single-canvas high-FPS danmu overlay.
 * Stops requestAnimationFrame completely when disabled, paused, or backgrounded,
 * and releases backing GPU buffers immediately on unmount or disable.
 */
export function DanmuOverlay({ videoRef, comments = emptyComments, enabled, options, mobile, mini, avoidNotice = false }: DanmuOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<DanmuEngine | null>(null)
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null)
  const viewportRef = useRef(emptyViewport)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const avoidNoticeRef = useRef(avoidNotice)
  avoidNoticeRef.current = avoidNotice
  const resizeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const engine = new DanmuEngine()
    engineRef.current = engine
    return () => {
      engine.dispose()
      engineRef.current = null
      const canvas = canvasRef.current
      if (canvas) {
        canvas.width = 0
        canvas.height = 0
      }
    }
  }, [])

  useEffect(() => {
    const engine = engineRef.current
    const video = videoRef.current
    if (!engine) return
    engine.setComments(comments, video?.currentTime ?? 0)
  }, [comments, videoRef])

  useEffect(() => {
    const canvas = canvasRef.current
    const video = videoRef.current
    const engine = engineRef.current
    if (!canvas || !video || !engine) return

    if (!enabled) {
      ctxRef.current = null
      viewportRef.current = emptyViewport
      canvas.width = 0
      canvas.height = 0
      return
    }

    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return
    ctxRef.current = ctx

    let rafId = 0

    const surface = mobile ? video : canvas
    const player = mobile ? video.parentElement : null
    const topControls = player?.querySelector<HTMLElement>('.player__top')
    const bottomControls = player?.querySelector<HTMLElement>('.player__bottom')
    const resize = () => {
      const rect = localRect(surface)
      let viewport = { ...emptyViewport, width: Math.floor(rect.width), height: Math.floor(rect.height) }
      if (mobile) {
        // Keep the picture width and use the vertical black bars for comments.
        const scale = video.videoWidth && video.videoHeight
          ? Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight)
          : 0
        const idle = player?.hasAttribute('data-idle')
        const topStyle = topControls ? getComputedStyle(topControls) : null
        const bottomStyle = bottomControls ? getComputedStyle(bottomControls) : null
        viewport = {
          width: Math.floor(video.videoWidth * scale),
          height: scale ? viewport.height : 0,
          topControls: !idle || topStyle?.opacity !== '0' ? (topControls?.offsetHeight ?? 0) : 0,
          bottomControls: !idle || bottomStyle?.opacity !== '0' ? (bottomControls?.offsetHeight ?? 0) : 0,
          safeTop: parseFloat(topStyle?.paddingTop ?? '0'),
          safeBottom: parseFloat(bottomStyle?.paddingBottom ?? '0'),
        }
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`
      }
      if (avoidNoticeRef.current && viewport.height > 0) {
        const notice = video.parentElement?.querySelector<HTMLElement>('.player__source-notice')
        if (notice) {
          const noticeRect = localRect(notice)
          const canvasRect = mobile ? localRect(canvas) : rect
          if (noticeRect.height > 0 && canvasRect.height > 0) {
            const top = Math.max(0, noticeRect.top - canvasRect.top - 4)
            const bottom = Math.min(viewport.height, noticeRect.bottom - canvasRect.top + 4)
            if (bottom > top) viewport.avoidBand = { top, bottom }
          }
        }
      }
      viewportRef.current = viewport
      const { width, height } = viewport
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.round(width * dpr)
      const targetH = Math.round(height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      engine.refreshOptions(ctx, width, height, renderOptions(optionsRef.current, viewport, mobile, mini))
    }

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const tick = () => {
      rafId = 0
      if (!enabled || document.hidden || video.paused || video.ended) return
      const { width, height } = viewportRef.current
      if (width > 0 && height > 0) {
        engine.draw(ctx, video.currentTime || 0, width, height, renderOptions(optionsRef.current, viewportRef.current, mobile, mini))
      }
      rafId = requestAnimationFrame(tick)
    }

    const startLoop = () => {
      if (rafId || !enabled || document.hidden || video.paused || video.ended) return
      rafId = requestAnimationFrame(tick)
    }

    const onSeeked = () => {
      engine.reset(video.currentTime || 0)
      const { width, height } = viewportRef.current
      if (width > 0 && height > 0) {
        ctx.clearRect(0, 0, width, height)
        if (!video.paused) startLoop()
      }
    }

    const onVisibility = () => {
      if (document.hidden) stopLoop()
      else startLoop()
    }

    const observer = new ResizeObserver(resize)
    observer.observe(surface)
    if (topControls) observer.observe(topControls)
    if (bottomControls) observer.observe(bottomControls)
    // Reserve room as soon as controls wake and release it when their fade ends.
    const controlsObserver = mini && player ? new MutationObserver(resize) : null
    const onControlsTransition = (event: TransitionEvent) => {
      if (event.propertyName === 'opacity' && (event.target === topControls || event.target === bottomControls)) resize()
    }
    if (player && controlsObserver) {
      controlsObserver.observe(player, { attributeFilter: ['data-idle'] })
      player.addEventListener('transitionend', onControlsTransition)
      player.addEventListener('transitioncancel', onControlsTransition)
    }
    resizeRef.current = resize
    resize()

    if (mobile) {
      video.addEventListener('loadedmetadata', resize)
      video.addEventListener('resize', resize)
      video.addEventListener('emptied', resize)
    }
    video.addEventListener('play', startLoop)
    video.addEventListener('playing', startLoop)
    video.addEventListener('pause', stopLoop)
    video.addEventListener('ended', stopLoop)
    video.addEventListener('seeked', onSeeked)
    document.addEventListener('visibilitychange', onVisibility)

    if (!video.paused && !video.ended && !document.hidden) startLoop()

    return () => {
      resizeRef.current = null
      stopLoop()
      observer.disconnect()
      controlsObserver?.disconnect()
      player?.removeEventListener('transitionend', onControlsTransition)
      player?.removeEventListener('transitioncancel', onControlsTransition)
      ctxRef.current = null
      video.removeEventListener('loadedmetadata', resize)
      video.removeEventListener('resize', resize)
      video.removeEventListener('emptied', resize)
      video.removeEventListener('play', startLoop)
      video.removeEventListener('playing', startLoop)
      video.removeEventListener('pause', stopLoop)
      video.removeEventListener('ended', stopLoop)
      video.removeEventListener('seeked', onSeeked)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, comments, mobile, mini, videoRef])

  useEffect(() => {
    resizeRef.current?.()
  }, [avoidNotice])

  // Repaint immediately when a setting changes while the video is paused.
  useEffect(() => {
    const engine = engineRef.current
    const ctx = ctxRef.current
    const video = videoRef.current
    const viewport = viewportRef.current
    const { width, height } = viewport
    if (!enabled || !engine || !ctx || !video || width <= 0 || height <= 0) return
    if (video.paused || video.ended) {
      engine.refreshOptions(ctx, width, height, renderOptions(optionsRef.current, viewport, mobile, mini))
    }
  }, [enabled, mobile, mini, options.opacity, options.fontSize, options.area, options.speed, options.colorMode, options.blockWords, videoRef])

  return <canvas className="player__danmu" ref={canvasRef} aria-hidden="true" data-enabled={enabled ? '' : undefined} />
}
