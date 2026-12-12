import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from '@base-ui/react/dialog'
import { Slider } from '@base-ui/react/slider'
import type Hls from 'hls.js'
import type { DanmuColorMode, MediaItem, Playback, Quality, Speed } from '../contract/types'
import type { IconName } from './icons/names'
import { DANMU_AREAS, DANMU_COLOR_MODES, DANMU_MAX_BLOCK_WORD_LENGTH, DANMU_MAX_BLOCK_WORDS, DANMU_SPEEDS, DEFAULT_DANMU, HISTORY_SAVE_SECONDS, OSD_MS, PLAYER_IDLE_MS, QUALITIES, SEEK_STEP_SECONDS, SPEEDS, UNMUTE_VOLUME, VOLUME_STEP } from '../contract/constants'
import { clock, endPosition, episodeHeading, episodeToPlay, nextEpisode, rangeOf, resumePosition, showSkipIntro, speedButtonLabel, speedLabel, startPosition, upNextSeconds, volumeIcon } from '../contract/rules'
import { fmt, t } from '../contract/copy'
import { extra } from '../copy.extra'
import type { Availability, CastSession, DanmuFetchResult, PlaySources } from '../shared/api'
import type { PlaybackRuntimeRules } from '../shared/api'
import { evaluateSwitch } from '../shared/rules/switch-budget'
import { shouldTakeOver } from '../shared/rules/buffer'
import type { BufferSample, BufferScene, FrameSample, SwitchEvent } from '../shared/rules/types'
import { dataAttr, EpisodeCells, EpisodeRangeBar, Icon, IconButton, pagedEpisodeRanges, SelectMenu } from './components'
import { DanmuOverlay } from './DanmuOverlay'
import { AirPlayCasting, DlnaCasting } from './PlayerCasting'
import { countBlockedDanmu } from './danmu-engine'
import { errorText, useCatalogueRevision, useNotify, useRemote, useUser } from './state'
import { back, episodePath, go, registerBackHandler } from './router'
import { bufferedRanges, playbackBuffer, playbackHistory, playbackProgress, qualityLevelIndex, resolutionQuality } from './player-model'
import { createFrameRateState, sampleFrameRate } from './playback-adaptation'
import { playbackPreferences as sessionPreferences } from './playback-preferences'
import { StartupWatchdog } from './startup-watchdog'
import { scorePlaybackOffsets, videoFrameSample, waitForSeek } from './playback-alignment'
import { isAppleMobile, isMobilePlatform } from './device'
import { localPoint, localRect } from './rotation'
import { checkAbort } from './abort'

/** A source that has shown nothing this long after it was chosen is replaced. */
const START_MS = 15_000
/** A picture that stands still this long while nothing arrives is replaced the same way. */
const STALL_MS = 20_000
// A source that could not be chosen is asked for again by itself before the viewer is told:
// most such failures are a network that stumbled for a moment. Answers that asking again
// cannot change (no source carries the work or the episode) are shown at once.
const RESOLVE_TRIES = 2
const RESOLVE_AGAIN_MS = 800
const FINAL_ANSWERS: string[] = [extra.sourceUnavailable, extra.noEpisode, extra.notFound, extra.invalidInput, extra.unsupportedPlayback, extra.linesExhausted, extra.customRouteNoneEnabled]
const finalAnswer = (error: unknown) => error instanceof Error && FINAL_ANSWERS.includes(error.message)
/** The next episode is prepared when this little of the current one is left. */
const PREPARE_NEXT_SECONDS = 90
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))
type ClockState = { position: number; duration: number; buffered: { start: number; end: number }[] }

export default function Player({
  id,
  episode: requested,
  requestedKey,
  embedded = false,
  onEpisodeChange,
  onSelectEpisode,
}: {
  id: string
  episode: number
  requestedKey?: string
  embedded?: boolean
  onEpisodeChange?: (episode: number, key?: string) => void
  onSelectEpisode?: (episode: number, key?: string) => void
}) {
  const { state } = useUser()
  const notify = useNotify()
  const history = useRef(state.history.find(entry => entry.id === id))
  const preferred = requested || Math.min(history.current?.episode ?? 1, 10000)
  const preferredKey = requested ? requestedKey : history.current?.episodeKey
  const item = useRemote(() => window.panda.data.subject(id), [id])
  const catalogueRevision = useCatalogueRevision(id)
  const availability = useRemote(() => window.panda.data.availability(id, preferred, preferredKey), [id, catalogueRevision, preferred, preferredKey], true)
  const [initial, setInitial] = useState<{ number: number; key?: string; catalogue?: Availability }>()
  useEffect(() => {
    if (initial || (!availability.data && !availability.error)) return
    const catalogue = availability.data
    const number = requested || (catalogue ? episodeToPlay(catalogue, preferred, preferredKey) : preferred)
    const key = requestedKey ?? (catalogue ? catalogue.episodeKeys?.[number - 1] : preferredKey)
    setInitial({ number, key, catalogue })
  }, [initial, requested, requestedKey, preferred, preferredKey, availability.data, availability.error])
  useEffect(() => {
    if (!embedded || !initial || !requested) return
    const key = requestedKey ?? availability.data?.episodeKeys?.[requested - 1]
    if (initial.number === requested && initial.key === key) return
    setInitial({ number: requested, key, catalogue: availability.data ?? initial.catalogue })
  }, [embedded, initial, requested, requestedKey, availability.data])
  useEffect(() => {
    if (initial) onEpisodeChange?.(initial.number, initial.key)
  }, [initial?.number, initial?.key])
  const leaveLoading = () => {
    if (embedded) {
      void window.panda.window.getState().then(s => {
        if (s.fullscreen) void window.panda.window.fullscreen(false).catch(error => notify(errorText(error)))
        else back('/')
      }, () => back('/'))
      return
    }
    back('/detail/' + id)
  }
  if (!item.data || !initial) {
    const Shell = embedded ? 'div' : 'main'
    return <Shell className="player" data-embedded={dataAttr(embedded)} aria-busy="true" data-error={dataAttr(item.error)} data-waiting={dataAttr(!item.error)}>
      <header className="player__top"><IconButton name="arrow-left" className="icon-btn--lg" label={t.action.back} onClick={leaveLoading} /></header>
      <div className="player__center"><span className="spinner" role="status" aria-label={extra.loading} /><div className="player__error empty" role="alert"><Icon name="alert" size="xl" /><p className="empty__text">{errorText(item.error)}</p><button className="btn" onClick={item.reload}>{t.action.retry}</button></div></div>
    </Shell>
  }
  // A refresh can replace the reference line. Keep showing the last known episode when its
  // identity disappears, until the viewer explicitly picks another entry.
  const incompatible = initial.key ? !availability.data?.episodeKeys?.includes(initial.key)
    : initial.catalogue && availability.data?.episodeKeys !== undefined
  const catalogue = incompatible ? initial.catalogue : availability.data
  const media: MediaItem = { ...item.data, ...catalogue, ...(item.data.type === 'variety' ? { unit: '期' as const } : {}) }
  return <PlayerMedia
    key={embedded ? `${media.id}:${initial.number}:${initial.key ?? ''}` : undefined}
    item={media}
    requested={initial.number}
    episodeKey={initial.key}
    catalogueRevision={catalogueRevision}
    embedded={embedded}
    onSelectEpisode={onSelectEpisode}
  />
}

function PlayerMedia({
  item,
  requested,
  episodeKey,
  catalogueRevision,
  embedded = false,
  onSelectEpisode,
}: {
  item: MediaItem
  requested: number
  episodeKey?: string
  catalogueRevision: number
  embedded?: boolean
  onSelectEpisode?: (episode: number, key?: string) => void
}) {
  const episode = episodeKey ? episodeToPlay(item, requested, episodeKey) : requested
  const { state, dispatch } = useUser()

  const notify = useNotify()
  const root = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const handoff = useRef<HTMLImageElement>(null)
  const handoffPending = useRef(false)
  const bridgeActive = useRef(false)
  const fallbackRequested = useRef(false)
  // Keep the last source that showed a picture until a replacement shows one too.
  const activeSource = useRef<Playback | null>(null)
  const sourceHealthy = useRef(false)
  const playRequested = useRef(true)
  const notifiedSwitchFailure = useRef<number | null>(null)
  const requestedSpeed = useRef<Speed>(sessionPreferences.speed ?? state.settings.speed)
  const activeSpeed = useRef<Speed>(sessionPreferences.activeSpeed ?? requestedSpeed.current)
  const panel = useRef<HTMLDivElement>(null)
  const panelClose = useRef<HTMLButtonElement>(null)
  const hls = useRef<Hls | null>(null)
  const initialHistory = useRef(state.history.find(entry => entry.id === item.id))
  // Requested playhead on the last presented source's timeline during a handoff.
  const retryPosition = useRef<number | null>(null)
  const prepared = useRef<number | undefined>(undefined)
  const started = useRef(false)
  const savingAt = useRef(0)
  const switchEvents = useRef<SwitchEvent[]>([])
  const bufferSamples = useRef<BufferSample[]>([])
  const detachMedia = useRef<(() => void) | undefined>(undefined)
  const installed = useRef<{ source: Playback; offset: number } | undefined>(undefined)
  /** Addresses rejected during the current recovery, until a replacement plays steadily. */
  const failedCandidates = useRef(new Set<string>())
  /** The last frame a healthy source showed, for aligning a switch away from a dead one. */
  const lastFrame = useRef<{ source: Playback; position: number; frame: FrameSample } | undefined>(undefined)
  /** Replaces the attached source's playback after it fails; set while a source is installed. */
  const failCurrent = useRef<(() => void) | undefined>(undefined)
  const [currentMedia, setCurrentMedia] = useState<Playback>()
  const noticeKey = JSON.stringify([item.id, episodeKey ?? requested])
  const lastNotice = useRef<string>(undefined)
  const [sourceNotice, setSourceNotice] = useState<string>()
  const cast = window.panda.cast
  const dlnaActive = useRef(false)
  const dlnaConnecting = useRef(false)
  const dlnaPosition = useRef<number | undefined>(undefined)
  const [television, setTelevision] = useState<CastSession>()
  const changeAirPlayAddress = useRef<(source: string, url?: string) => void>(undefined)
  const [airPlayReadyUrl, setAirPlayReadyUrl] = useState<string | null>()
  const seekRevision = useRef(0)
  const pendingSwitch = useRef<AbortController | undefined>(undefined)
  const bufferScene = useRef<BufferScene>('playing')
  const playbackRules = useRef<PlaybackRuntimeRules | undefined>(undefined)
  const autoAdvanced = useRef(false)
  const mounted = useRef(true)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const osdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const volumeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const handoffTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const startupWatch = useRef<StartupWatchdog | null>(null)
  const [quality, setQuality] = useState<Quality>(sessionPreferences.quality ?? state.settings.quality)
  const [speed, setSpeed] = useState<Speed>(activeSpeed.current)
  const [volume, setVolumeState] = useState(state.settings.volume)
  const [muted, setMuted] = useState(state.settings.muted)
  const [request, setRequest] = useState<{
    revision: number
    retry: boolean
    retainCurrent?: boolean
    userRetry?: boolean
    retryFailure?: 'probe' | 'stall'
    from?: string
    failedCandidates?: string[]
  }>({ revision: 0, retry: false })
  const playback = useRemote(() => {
    if (installed.current || request.revision > 0) return window.panda.data.prepareSwitch(item.id, requested, {
      quality, episodeKey, from: request.from, retry: request.retry, userRetry: request.retry && request.userRetry, failure: request.retry ? request.retryFailure : undefined,
      failedCandidates: request.failedCandidates,
    })
    return window.panda.data.playback(item.id, requested, quality, episodeKey)
  }, [item.id, requested, episodeKey, quality, request.revision], true, request.revision)
  const [lines, setLines] = useState<PlaySources>()
  const [resolveTries, setResolveTries] = useState(0)
  // The same cached error can recur in a later request. Track the request that triggered the retry.
  const [askedAgain, setAskedAgain] = useState<number | null>(null)
  const retryingRequest = askedAgain === request.revision
  // A failed manual choice is the viewer's answer, not a failure to ask again by itself.
  const manualFailed = Boolean(request.from && playback.error)
  const resolvingAgain = !manualFailed && Boolean(playback.error) && (retryingRequest || (!finalAnswer(playback.error) && resolveTries < RESOLVE_TRIES))
  useEffect(() => { sessionPreferences.observeDefaults(state.settings) }, [state.settings])
  useEffect(() => {
    let active = true
    void window.panda.data.playbackRules().then(value => { if (active) playbackRules.current = value }, () => {})
    return () => { active = false }
  }, [])
  useEffect(() => { setResolveTries(0) }, [item.id, episode])
  useEffect(() => { if (playback.data) setResolveTries(0) }, [playback.data])
  useEffect(() => {
    if (!resolvingAgain || retryingRequest) return
    const timer = setTimeout(() => { setAskedAgain(request.revision); setResolveTries(value => value + 1); setRequest(value => ({ ...value, userRetry: false, retryFailure: undefined, revision: value.revision + 1 })) }, RESOLVE_AGAIN_MS)
    return () => clearTimeout(timer)
  }, [resolvingAgain, playback.error, request.revision, retryingRequest])
  const [paused, setPaused] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [ready, setReady] = useState(false)
  const [time, setTime] = useState<ClockState>({ position: 0, duration: 0, buffered: [] })
  const [dragPosition, setDragPosition] = useState<number | null>(null)
  const [hover, setHover] = useState(0)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelRangeFrom, setPanelRangeFrom] = useState<number>()
  useEffect(() => { setPanelRangeFrom(undefined) }, [item.id, episode, panelOpen])
  const panelRanges = useMemo(
    () => embedded ? pagedEpisodeRanges(item.episodes ?? 0, item.episodeTitles?.length ? 10 : 20, item.episodeNumbers) : [],
    [embedded, item.episodes, item.episodeTitles?.length, item.episodeNumbers],
  )
  const activePanelRange = panelRanges.find(entry => entry.from === panelRangeFrom) ?? rangeOf(panelRanges, episode)
  const [danmuOpen, setDanmuOpen] = useState(false)
  const [danmuLoading, setDanmuLoading] = useState(false)
  const [danmuData, setDanmuData] = useState<DanmuFetchResult | null>(null)
  const [danmuKeyword, setDanmuKeyword] = useState('')
  const [danmuBlockInput, setDanmuBlockInput] = useState('')
  const [danmuQuery, setDanmuQuery] = useState<{ keyword?: string; candidateId?: string; revision: number }>({ revision: 0 })
  const [cancelled, setCancelled] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [idle, setIdle] = useState(false)
  const [osd, setOsd] = useState<{ name: IconName; text: string } | null>(null)
  const [levels, setLevels] = useState<{ quality: Quality; index: number; bitrate: number }[]>([])
  const [actualQuality, setActualQuality] = useState<Quality | undefined>()
  const hasAlternative = (lines?.list.length ?? 0) > 1
  const bridgingActiveLine = Boolean(bridgeActive.current && sourceHealthy.current && activeSource.current && started.current && video.current)
  const upcoming = nextEpisode(item, episode)
  const hasNext = upcoming !== undefined
  const error = resolvingAgain || manualFailed || bridgingActiveLine ? null : playback.error
  const busy = (!bridgingActiveLine && playback.loading) || waiting || (resolvingAgain && !bridgingActiveLine)
  const latest = useRef({ item, episode, settings: state.settings, panelOpen, danmuOpen, dragPosition, error, cancelled, volume, muted, hasAlternative, fullscreen })
  latest.current = { item, episode, settings: state.settings, panelOpen, danmuOpen, dragPosition, error, cancelled, volume, muted, hasAlternative, fullscreen }
  const danmuEnabled = state.settings.danmuEnabled ?? DEFAULT_DANMU.enabled
  const danmuOpacity = state.settings.danmuOpacity ?? DEFAULT_DANMU.opacity
  const danmuFontSize = state.settings.danmuFontSize ?? DEFAULT_DANMU.fontSize
  const danmuArea = state.settings.danmuArea ?? DEFAULT_DANMU.area
  const danmuSpeed = state.settings.danmuSpeed ?? DEFAULT_DANMU.speed
  const danmuColorMode: DanmuColorMode = state.settings.danmuColorMode ?? DEFAULT_DANMU.colorMode
  const danmuBlockWords = state.settings.danmuBlockWords ?? DEFAULT_DANMU.blockWords
  const mini = Boolean(embedded && !fullscreen)
  const platform = window.panda?.app.platform ?? 'win32'
  const mobile = isMobilePlatform(platform)
  const mobileWatch = embedded && mobile
  const mobileFullscreen = mobileWatch && fullscreen
  const appleMobile = isAppleMobile(platform)
  const danmuOptions = {
    opacity: danmuOpacity,
    fontSize: danmuFontSize,
    area: danmuArea,
    speed: danmuSpeed,
    colorMode: danmuColorMode,
    blockWords: danmuBlockWords,
  }
  const blockedDanmuCount = useMemo(() => countBlockedDanmu(danmuData?.comments ?? [], danmuBlockWords), [danmuData?.comments, danmuBlockWords])
  const episodeTitle = item.episodeTitles?.[episode - 1]
  const position = dragPosition ?? time.position
  const end = endPosition(currentMedia ?? {}, time.duration, state.settings)
  const upNext = !television && time.duration > 0 ? upNextSeconds(time.position, end, { hasNext, autoNext: state.settings.autoNext, cancelled }) : null
  const choices = levels.length > 1 ? QUALITIES.filter(q => levels.some(level => level.quality === q)) : currentMedia?.qualities ?? []
  const level = muted ? 0 : volume

  const tapState = useRef<{ time: number; x: number; timer?: ReturnType<typeof setTimeout> }>({ time: 0, x: 0 })

  const wake = () => {
    if (!mounted.current) return
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => {
      const current = latest.current
      const hovered = !mobile && Boolean(root.current?.querySelector('.player__top:hover, .player__bottom:hover, .danmu-pop:hover, :focus-visible'))
      const occupied = video.current?.paused || video.current?.seeking || current.panelOpen || current.danmuOpen || current.dragPosition !== null || current.error || document.querySelector('.menu') || hovered
      if (occupied) wake()
      else setIdle(true)
    }, PLAYER_IDLE_MS)
  }
  const showOsd = (name: IconName, text: string) => {
    setOsd({ name, text }); clearTimeout(osdTimer.current)
    osdTimer.current = setTimeout(() => setOsd(null), OSD_MS)
  }
  const save = async (v = video.current) => {
    if (!v || !started.current) return
    const current = latest.current
    const entry = playbackHistory(item.id, current.episode, dlnaPosition.current ?? v.currentTime, v.duration, nextEpisode(current.item, current.episode), Date.now(), current.item.episodeKeys)
    if (!entry) return
    if (episodeKey && entry.episode === current.episode) entry.episodeKey = episodeKey
    savingAt.current = Date.now()
    try { await dispatch({ type: 'history:record', entry }) }
    catch (error) { if (mounted.current) notify(errorText(error)) }
  }
  const saveVolume = async () => {
    clearTimeout(volumeTimer.current)
    try { await dispatch({ type: 'settings', patch: { volume: latest.current.volume, muted: latest.current.muted } }) }
    catch (error) { notify(errorText(error)) }
  }
  const setVolume = (next: number, show = false, mute = false) => {
    const value = clamp(next)
    latest.current.volume = value; latest.current.muted = mute
    setVolumeState(value); setMuted(mute)
    if (video.current) { video.current.volume = value; video.current.muted = mute }
    clearTimeout(volumeTimer.current)
    volumeTimer.current = setTimeout(() => void saveVolume(), 200)
    if (show) showOsd(volumeIcon(value, mute), Math.round((mute ? 0 : value) * 100) + '%')
    wake()
  }
  const mute = () => {
    const current = latest.current
    const off = !current.muted && current.volume > 0
    const value = current.volume === 0 && !off ? UNMUTE_VOLUME : current.volume
    setVolume(value, false, off)
    showOsd(volumeIcon(value, off), off ? t.player.mute : Math.round(value * 100) + '%')
  }
  /** Keeps a frame from the source that is playing, to align the next one against. */
  const captureFrame = (v = video.current) => {
    const source = activeSource.current
    if (!v || !source || !sourceHealthy.current) return
    const frame = videoFrameSample(v)
    if (frame.valid) lastFrame.current = { source, position: v.currentTime, frame }
  }
  const seekTo = (seconds: number) => {
    if (dlnaActive.current || dlnaConnecting.current) return
    const v = video.current
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
    captureFrame(v)
    seekRevision.current++
    v.currentTime = clamp(seconds, 0, v.duration)
    // A seek can arrive after metadata but before the candidate has shown its first frame.
    const media = installed.current
    const offset = media && media.source !== activeSource.current ? media.offset : 0
    retryPosition.current = Math.max(0, v.currentTime - offset)
    setTime(value => ({ ...value, position: v.currentTime }))
    autoAdvanced.current = false
    wake()
  }
  const play = () => {
    if (dlnaActive.current || dlnaConnecting.current) return
    const v = video.current
    if (!v || error) return
    if (!ready) {
      playRequested.current = !playRequested.current
      setPaused(!playRequested.current)
      startupWatch.current?.setEnabled(playRequested.current)
      if (!playRequested.current) v.pause()
      wake()
      return
    }
    if (v.ended) seekTo(0)
    if (v.paused) {
      playRequested.current = true
      const fail = failCurrent.current
      void v.play().catch(reason => {
        if (reason.name !== 'NotAllowedError' && reason.name !== 'AbortError') fail?.()
      })
    } else {
      playRequested.current = false
      v.pause()
    }
    wake()
  }
  const startCast = (session: CastSession) => {
    dlnaActive.current = true
    dlnaPosition.current = session.position
    setTelevision(session)
    playRequested.current = false
    video.current?.pause()
    wake()
  }
  const endCast = (position: number) => {
    dlnaActive.current = false
    dlnaConnecting.current = false
    dlnaPosition.current = undefined
    if (!mounted.current) return
    setTelevision(undefined)
    seekTo(position)
    void save()
  }
  const next = () => {
    if (dlnaActive.current || dlnaConnecting.current) return
    const current = latest.current
    const target = nextEpisode(current.item, current.episode)
    if (target === undefined || autoAdvanced.current) return
    autoAdvanced.current = true
    void save()
    const nextKey = current.item.episodeKeys?.[target - 1]
    if (onSelectEpisode) onSelectEpisode(target, nextKey)
    else go(episodePath(item.id, target, nextKey), { replace: true })
  }
  // Where the next source takes over: where this one got to, or where it was meant to start
  // when it never showed a picture.
  const keepPosition = () => {
    const v = video.current
    if (v && sourceHealthy.current) retryPosition.current = v.currentTime
  }
  // An automatic retry after a real failure is not spending a switch budget: every line
  // address still has to be tried. Only the preventive low-buffer switch is rate-limited.
  const retry = (automatic = false, failure?: 'probe' | 'stall', failed?: Playback) => {
    if (automatic) {
      if (failed?.candidateId) failedCandidates.current.add(failed.candidateId)
      showOsd('refresh', extra.restoringSource)
    } else failedCandidates.current.clear()
    pendingSwitch.current?.abort()
    keepPosition()
    void save()
    const canBridge = Boolean(sourceHealthy.current && activeSource.current && started.current && video.current && video.current.readyState >= 2)
    // A failed candidate may have no decoded frames. Keep the snapshot from the last good line.
    handoffPending.current ||= Boolean(started.current && video.current && video.current.readyState >= 2)
    bridgeActive.current = canBridge
    setWaiting(!canBridge); setReady(canBridge); setIdle(false)
    if (!automatic) setResolveTries(0)
    const rejected = failed?.candidateId ? [...failedCandidates.current] : undefined
    setRequest(value => ({ revision: value.revision + 1, retry: true, retainCurrent: automatic && canBridge && !failed,
      userRetry: !automatic, retryFailure: failure, failedCandidates: rejected }))
  }
  const changeLine = (key: string) => {
    if (key === lines?.current) return
    failedCandidates.current.clear()
    pendingSwitch.current?.abort()
    bufferSamples.current = []
    keepPosition()
    void save()
    if (sourceHealthy.current && video.current) playRequested.current = !video.current.paused
    const canBridge = Boolean(sourceHealthy.current && activeSource.current && started.current && video.current && video.current.readyState >= 2)
    handoffPending.current = canBridge
    bridgeActive.current = canBridge
    fallbackRequested.current = false
    setWaiting(!canBridge); setReady(canBridge); setIdle(false)
    setResolveTries(0)
    showOsd('refresh', extra.switchingLine)
    setRequest(value => ({ revision: value.revision + 1, retry: false, from: key }))
  }
  const changeQuality = (value: Quality) => {
    pendingSwitch.current?.abort()
    sessionPreferences.quality = value
    const target = qualityLevelIndex(levels, value)
    setRequest(request => ({ revision: request.revision, retry: false, from: request.from }))
    if (hls.current && target !== undefined && levels.length > 1) { hls.current.currentLevel = target; hls.current.autoLevelCapping = target; setActualQuality(value); setQuality(value); return }
    keepPosition()
    setQuality(value)
  }
  const changeSpeed = (value: Speed) => {
    sessionPreferences.speed = value
    sessionPreferences.activeSpeed = value
    requestedSpeed.current = value
    activeSpeed.current = value
    setSpeed(value)
    if (video.current) { video.current.defaultPlaybackRate = value; video.current.playbackRate = value }
  }
  const toggleFullscreen = () => {
    if (mobileFullscreen) return
    void window.panda.window.fullscreen(!fullscreen).catch(error => notify(errorText(error)))
  }
  const updateDanmuSetting = (patch: Partial<typeof state.settings>) => {
    void dispatch({ type: 'settings', patch }).catch(error => notify(errorText(error)))
  }
  const addDanmuBlockWords = (raw: string) => {
    const incoming = raw
      .split(/[,，\n]+/)
      .map(part => part.trim().slice(0, DANMU_MAX_BLOCK_WORD_LENGTH))
      .filter(Boolean)
    if (!incoming.length) return
    const next = [...danmuBlockWords]
    const seen = new Set(next.map(w => w.toLowerCase()))
    let overflow = false
    for (const word of incoming) {
      const key = word.toLowerCase()
      if (seen.has(key)) continue
      if (next.length >= DANMU_MAX_BLOCK_WORDS) { overflow = true; break }
      seen.add(key)
      next.push(word)
    }
    if (overflow) notify(fmt(extra.danmuBlockLimit, { n: DANMU_MAX_BLOCK_WORDS }))
    if (next.length !== danmuBlockWords.length) updateDanmuSetting({ danmuBlockWords: next })
    setDanmuBlockInput('')
  }
  const removeDanmuBlockWord = (word: string) => {
    const target = word.toLowerCase()
    updateDanmuSetting({ danmuBlockWords: danmuBlockWords.filter(w => w.toLowerCase() !== target) })
  }
  const clearDanmuBlockWords = () => {
    if (danmuBlockWords.length) updateDanmuSetting({ danmuBlockWords: [] })
  }
  const toggleDanmu = () => {
    const nextEnabled = !(latest.current.settings.danmuEnabled ?? DEFAULT_DANMU.enabled)
    updateDanmuSetting({ danmuEnabled: nextEnabled })
    showOsd('subtitles', nextEnabled ? extra.danmuOn : extra.danmuOff)
    if (!nextEnabled) setDanmuOpen(false)
    wake()
  }
  const leave = () => {
    if (embedded && latest.current.fullscreen) {
      void window.panda.window.fullscreen(false).catch(error => notify(errorText(error)))
      return
    }
    pendingSwitch.current?.abort()
    void window.panda.danmu?.cancel('player').catch(() => {})
    void save()
    void window.panda.window.fullscreen(false).catch(error => notify(errorText(error)))
    back(embedded ? '/' : '/detail/' + item.id)
  }
  const pip = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else if (video.current && ready) await video.current.requestPictureInPicture()
    } catch { notify(extra.unavailable) }
  }
  const controls = useRef({ save, saveVolume, play, seekTo, mute, next, leave, toggleFullscreen, toggleDanmu, setVolume, wake })
  controls.current = { save, saveVolume, play, seekTo, mute, next, leave, toggleFullscreen, toggleDanmu, setVolume, wake }

  useEffect(() => {
    if (!playback.error || resolvingAgain) return
    if (request.from) {
      if (!fallbackRequested.current) {
        fallbackRequested.current = true
        setResolveTries(0)
        setAskedAgain(null)
        retry(true)
      }
      return
    }
    if (!bridgingActiveLine || notifiedSwitchFailure.current === request.revision) return
    notifiedSwitchFailure.current = request.revision
    setWaiting(false)
    setReady(true)
    notify(extra.lineSwitchFailed)
  }, [bridgingActiveLine, playback.error, resolvingAgain, request.from, request.revision, notify])

  useEffect(() => {
    mounted.current = true
    const playerRoot = root.current
    const removeFlush = window.panda.app.onBeforeClose(async () => { await controls.current.save(); await controls.current.saveVolume() })
    const removeWindow = window.panda.window.subscribe(value => setFullscreen(value.fullscreen))
    void window.panda.window.getState().then(value => setFullscreen(value.fullscreen))
    let lastXY = ''
    const move = (event: globalThis.PointerEvent) => {
      const xy = event.clientX + ':' + event.clientY
      if (xy !== lastXY) { lastXY = xy; controls.current.wake() }
    }
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || latest.current.panelOpen || document.querySelector('.menu[data-open], .cast-dialog')) return
      const target = event.target as HTMLElement
      const onSlider = Boolean(target.closest('.slider'))
      if (!onSlider && target.matches('input,textarea,[contenteditable=true]')) return
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      if (key === ' ' && target.closest('button,a')) return
      const actions = controls.current
      actions.wake()
      if (key === ' ' || key === 'k') actions.play()
      else if (onSlider && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)) return
      else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        const forward = key === 'ArrowRight'
        actions.seekTo((video.current?.currentTime ?? 0) + (forward ? 1 : -1) * SEEK_STEP_SECONDS)
        showOsd(forward ? 'forward' : 'rewind', fmt(t.player.seconds, { n: SEEK_STEP_SECONDS }))
      } else if (key === 'ArrowUp' || key === 'ArrowDown') actions.setVolume((latest.current.muted ? 0 : latest.current.volume) + (key === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP), true)
      else if (key === 'm') actions.mute()
      else if (key === 'd') actions.toggleDanmu()
      else if (key === 'f') actions.toggleFullscreen()
      else if (key === 'n') actions.next()
      else if (key === 'Escape') {
        if (latest.current.danmuOpen) { setDanmuOpen(false); event.preventDefault(); return }
        void window.panda.window.getState().then(value => {
          if (!value.fullscreen) actions.leave()
          else return window.panda.window.fullscreen(false)
        }).catch(error => notify(errorText(error)))
      }
      else return
      event.preventDefault()
    }
    document.addEventListener('keydown', keyboard)
    playerRoot?.addEventListener('pointermove', move)
    controls.current.wake()
    return () => {
      mounted.current = false
      removeFlush(); removeWindow()
      document.removeEventListener('keydown', keyboard)
      playerRoot?.removeEventListener('pointermove', move)
      clearTimeout(idleTimer.current); clearTimeout(osdTimer.current); clearTimeout(volumeTimer.current); clearTimeout(handoffTimer.current)
      void controls.current.saveVolume()
      if (!embedded && !location.hash.startsWith('#/play/')) void window.panda.window.fullscreen(false)
    }
  }, [])

  useEffect(() => {
    if (!fullscreen || mobileWatch) return
    return registerBackHandler(() => {
      void window.panda.window.fullscreen(false).catch(error => notify(errorText(error)))
      return true
    })
  }, [fullscreen, mobileWatch, notify])

  useEffect(() => {
    if (!danmuOpen) return
    return registerBackHandler(() => {
      setDanmuOpen(false)
      return true
    })
  }, [danmuOpen])

  useEffect(() => {
    if (!panelOpen) return
    return registerBackHandler(() => {
      setPanelOpen(false)
      return true
    })
  }, [panelOpen])

  useEffect(() => {
    wake()
  }, [panelOpen, danmuOpen])

  useEffect(() => {
    setDanmuData(null)
    setDanmuKeyword('')
    setDanmuQuery({ revision: 0 })
  }, [item.id, episode])

  useEffect(() => {
    if (!danmuEnabled || !window.panda?.danmu) {
      setDanmuLoading(false)
      void window.panda?.danmu?.cancel('player').catch(() => {})
      return
    }
    let active = true
    setDanmuLoading(true)
    void window.panda.danmu.fetch({
      id: item.id,
      episode,
      episodeTitle,
      keyword: danmuQuery.keyword,
      candidateId: danmuQuery.candidateId,
      requestKey: 'player',
    }).then(result => {
      if (active) setDanmuData(result)
    }, () => {
      if (active) setDanmuData(prev => prev ?? { comments: [], candidates: [], totalRaw: 0 })
    }).finally(() => {
      if (active) setDanmuLoading(false)
    })
    return () => {
      active = false
      void window.panda?.danmu?.cancel('player').catch(() => {})
    }
  }, [danmuEnabled, item.id, episode, episodeTitle, danmuQuery.keyword, danmuQuery.candidateId, danmuQuery.revision])

  useEffect(() => () => {
    pendingSwitch.current?.abort()
    detachMedia.current?.()
    detachMedia.current = undefined
    installed.current = undefined
    activeSource.current = null
  }, [])

  useEffect(() => {
    const v = video.current
    const source = playback.data
    if (!v || !source || playback.loading || playback.error || source === installed.current?.source) return
    const controller = new AbortController()
    pendingSwitch.current = controller
    const { signal } = controller
    const initialize = async () => {
      const nativeHls = appleMobile && Boolean(v.canPlayType('application/vnd.apple.mpegurl'))
      const origin = activeSource.current
      const fromKey = origin?.sourceKey
      const originAttached = origin === installed.current?.source
      let offset = 0
      // A dead source can keep its clock but no longer seek: align against the last frame it
      // actually decoded. A source that never showed a picture has no anchor to check.
      if (origin && fromKey && source.sourceKey && fromKey !== source.sourceKey) {
        const rules = playbackRules.current ?? await window.panda.data.playbackRules()
        // A seek during frame verification invalidates the old anchor. The old media
        // stays attached and retains its clock, event handlers and playback intent.
        for (;;) {
          checkAbort(signal)
          if (v.seeking && sourceHealthy.current) await waitForSeek(v, signal)
          // Only a source that is still healthy can be sampled now; a failed one supplies
          // the frame it decoded last, together with the position that frame belongs to.
          const anchor = !sourceHealthy.current && lastFrame.current?.source === origin ? lastFrame.current : undefined
          const revision = seekRevision.current
          const position = anchor?.position ?? (originAttached ? v.currentTime : retryPosition.current ?? 0)
          const startedAt = performance.now()
          const input = {
            workId: item.id, episode, position,
            from: { sourceKey: fromKey, duration: origin.duration, durationSource: origin.durationSource, fingerprint: origin.manifestFingerprint },
            to: { sourceKey: source.sourceKey, duration: source.duration, durationSource: source.durationSource, fingerprint: source.manifestFingerprint },
            capability: 'frames' as const,
            elapsedMs: 0,
          }
          let verdict = await window.panda.data.align(input)
          checkAbort(signal)
          if (revision !== seekRevision.current) continue
          if (verdict.candidateOffsets?.length) {
            const frame = anchor?.frame ?? (originAttached ? videoFrameSample(v) : undefined)
            if (!frame?.valid) throw new Error('frames-unavailable')
            const samplePosition = anchor?.position ?? v.currentTime
            const remaining = rules.alignment.frameBudgetMs - (performance.now() - startedAt)
            if (remaining <= 0) throw new Error('over-budget')
            const samples = await scorePlaybackOffsets(source, samplePosition, verdict.candidateOffsets.slice(0, rules.alignment.sampleLimit), frame, remaining, signal, nativeHls)
            checkAbort(signal)
            if (revision !== seekRevision.current) continue
            verdict = await window.panda.data.align({ ...input, position: samplePosition, samples, elapsedMs: performance.now() - startedAt })
          }
          checkAbort(signal)
          if (revision !== seekRevision.current) continue
          if (verdict.offsetSeconds === undefined || (verdict.layer !== 'offset-cache' && !verdict.verified)) throw new Error(verdict.reason ?? 'no-match')
          offset = verdict.offsetSeconds
          break
        }
      }
      const Hls = source.format === 'hls' && !nativeHls ? (await import('hls.js')).default : undefined
      checkAbort(signal)
      if (source.selectionId !== undefined && !await window.panda.data.acceptSwitch(item.id, requested, source.selectionId, episodeKey)) throw new Error(extra.lineSwitchFailed)
      checkAbort(signal)
      if (request.retainCurrent && sourceHealthy.current && origin?.candidateId && origin.candidateId === source.candidateId) {
        handoffPending.current = false
        bridgeActive.current = false
        setReady(true)
        setWaiting(!v.paused && v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)
        return
      }
      if (sourceHealthy.current) { captureFrame(v); keepPosition() }
      const position = retryPosition.current
      const startAt = position === null ? resumePosition(initialHistory.current, episode, episodeKey) || startPosition(source, latest.current.settings)
        : Math.max(0, position + offset)
      retryPosition.current ??= startAt
      detachMedia.current?.()
      installed.current = { source, offset }
      setCurrentMedia(source)
      if (!source.builtIn) setSourceNotice(undefined)
      started.current = false
      sourceHealthy.current = false
      setWaiting(true); setReady(false); setPaused(!playRequested.current); setLevels([]); setActualQuality(source.quality)
      v.volume = latest.current.volume; v.muted = latest.current.muted
      v.defaultPlaybackRate = activeSpeed.current; v.playbackRate = activeSpeed.current
      let active = true, failed = false, recovered = false, positioned = false, sourceStarted = false, progressAt = Date.now()
      bufferScene.current = 'playing'
      let frameState = createFrameRateState()
      let lastPosition = -1
      let recoveryProgressFrom: number | undefined
      let lastHealthAt = Date.now()
      let lastHealthPosition = v.currentTime
      let buffering = false
      let nextHealthFlush = Date.now() + 5000
      let healthPlaySeconds = 0
      let healthStallSeconds = 0
      bufferSamples.current = [{ at: Date.now(), ahead: 0, position: v.currentTime }]
      const alive = () => { progressAt = Date.now() }
      const listeners: Array<[string, EventListener]> = []
      const on = (name: string, listener: () => void) => { v.addEventListener(name, listener); listeners.push([name, listener]) }
      let address = source.url
      let airPlayPosition: number | undefined
      let airPlayTimeout: ReturnType<typeof setTimeout> | undefined
      const restoreAddress = () => {
        changeAddress(source.url)
        setAirPlayReadyUrl(null)
      }
      const changeAddress = (mediaUrl: string, url = mediaUrl) => {
        if (source.url !== mediaUrl || address === url) return
        airPlayPosition ??= v.currentTime
        address = url
        clearTimeout(airPlayTimeout)
        setAirPlayReadyUrl(undefined)
        v.src = url
        if (url !== source.url) airPlayTimeout = setTimeout(restoreAddress, START_MS)
      }
      if (appleMobile && !Hls) changeAirPlayAddress.current = changeAddress
      const refresh = () => {
        if (!active) return
        const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0
        if (handoffPending.current && !sourceStarted) return
        setTime({ position: v.currentTime || 0, duration, buffered: bufferedRanges(v.buffered, duration) })
      }
      const fail = () => {
        if (!active || failed) return
        if (dlnaActive.current || dlnaConnecting.current) return
        if (address !== source.url) {
          restoreAddress()
          return
        }
        failed = true
        setSourceNotice(undefined)
        captureFrame(v)
        keepPosition()
        sourceHealthy.current = false
        v.pause()
        retry(true, sourceStarted ? 'stall' : 'probe', source)
      }
      failCurrent.current = fail
      const startup = new StartupWatchdog(START_MS, () => { if (active && !sourceStarted && playRequested.current) fail() })
      startupWatch.current = startup
      const advance = () => {
        if (dlnaActive.current || dlnaConnecting.current) return
        const current = latest.current
        if (current.settings.autoNext && !current.cancelled) next()
        else v.pause()
        void save()
      }
      on('loadedmetadata', () => {
        if (!Number.isFinite(v.duration) || v.duration <= 0) return fail()
        v.defaultPlaybackRate = activeSpeed.current; v.playbackRate = activeSpeed.current
        setSpeed(activeSpeed.current)
        setReady(true)
        if (airPlayPosition !== undefined) {
          const position = airPlayPosition
          airPlayPosition = undefined
          if (position > 0) v.currentTime = clamp(position, 0, Math.max(0, v.duration - 0.1))
        } else if (!positioned) {
          positioned = true
          // hls.js has already started there; a file is moved to it here.
          if (startAt > 0 && Math.abs(v.currentTime - startAt) > 1) v.currentTime = clamp(startAt, 0, Math.max(0, v.duration - 0.1))
        }
        if (address !== source.url) {
          clearTimeout(airPlayTimeout)
          setAirPlayReadyUrl(address)
        }
        refresh()
        if (playRequested.current) void v.play().catch(error => { if (error.name === 'NotAllowedError') { sourceStarted = true; setPaused(true); setWaiting(false) } else if (error.name !== 'AbortError') fail() })
      })
      on('durationchange', refresh); on('progress', refresh)
      on('play', () => {
        if (v.paused) return
        startup.setEnabled(playRequested.current); setPaused(false); wake()
      })
      const takeOver = () => {
        if (failed) return
        startup.finish()
        sourceStarted = true; started.current = true; activeSource.current = source; sourceHealthy.current = true
        captureFrame(v)
        bufferScene.current = 'playing'; bufferSamples.current = []
        handoffPending.current = false
        bridgeActive.current = false
        if (handoff.current?.hasAttribute('data-visible')) {
          handoff.current?.removeAttribute('data-visible')
          clearTimeout(handoffTimer.current)
          handoffTimer.current = setTimeout(() => { if (!handoff.current?.hasAttribute('data-visible')) handoff.current?.removeAttribute('src') }, 240)
        }
      }
      on('playing', () => {
        takeOver(); alive()
        if (!failed && source.builtIn && lastNotice.current !== noticeKey) {
          lastNotice.current = noticeKey
          setSourceNotice(noticeKey)
        }
        buffering = false
        try {
          const quality = v.getVideoPlaybackQuality()
          frameState = createFrameRateState()
          frameState = sampleFrameRate(frameState, { at: Date.now(), totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames }, activeSpeed.current, requestedSpeed.current).state
        } catch { frameState = createFrameRateState() }
        setPaused(false); setWaiting(false); refresh(); wake()
      })
      on('pause', () => {
        recoveryProgressFrom = undefined
        startup.setEnabled(false); frameState = createFrameRateState(); setPaused(true); setWaiting(false); setIdle(false); void save()
      })
      on('waiting', () => {
        recoveryProgressFrom = undefined
        frameState = createFrameRateState(); buffering = true; if (!v.paused) setWaiting(true)
      })
      on('seeking', () => {
        recoveryProgressFrom = undefined
        seekRevision.current++; frameState = createFrameRateState(); bufferSamples.current = []; alive(); setWaiting(!v.paused); refresh()
      })
      on('seeked', () => { frameState = createFrameRateState(); buffering = false; bufferScene.current = 'seek'; setWaiting(false); refresh(); void save() })
      on('canplay', () => {
        frameState = createFrameRateState(); setWaiting(false); refresh()
        if (!playRequested.current && !v.seeking) { takeOver(); setPaused(true) }
      })
      on('timeupdate', () => {
        refresh()
        const current = latest.current
        // The next episode's source is chosen before this one ends, so it starts without a wait.
        const following = nextEpisode(current.item, current.episode)
        if (following !== undefined && prepared.current !== following && v.duration > 0 && v.duration - v.currentTime <= PREPARE_NEXT_SECONDS) {
          prepared.current = following
          void window.panda.data.playback(item.id, following, sessionPreferences.wantedQuality(current.settings), current.item.episodeKeys?.[following - 1]).catch(() => {})
        }
        if (!v.paused && current.settings.skipIntro && source.intro && v.currentTime >= source.intro.start && v.currentTime < source.intro.end) v.currentTime = Math.min(source.intro.end, v.duration)
        if (started.current && Date.now() - savingAt.current >= HISTORY_SAVE_SECONDS * 1000) { captureFrame(v); void save() }
        if (!v.paused && !v.seeking && current.settings.skipIntro && source.outro !== undefined && v.currentTime >= source.outro && v.currentTime < v.duration) {
          if (current.settings.autoNext && !current.cancelled && following !== undefined) next()
          else v.currentTime = v.duration
        }
      })
      on('ended', () => { setSourceNotice(undefined); advance() })
      on('error', () => { if (!hls.current) fail() })
      if (Hls?.isSupported()) {
        // Fill the forward buffer during playback and cap retained media behind the playhead.
        // Failed fragments retry briefly, then the player watchdog can move to another source.
        const instance = new Hls({
          enableWorker: true,
          capLevelToPlayerSize: true,
          startFragPrefetch: true,
          maxBufferLength: mobile ? 45 : 90,
          maxMaxBufferLength: mobile ? 90 : 180,
          maxBufferSize: (mobile ? 48 : 96) * 1000 * 1000,
          maxBufferHole: 0.2,
          backBufferLength: mobile ? 15 : 30,
          manifestLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 8_000,
              maxLoadTimeMs: 15_000,
              timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 4_000 },
            },
          },
          playlistLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 8_000,
              maxLoadTimeMs: 15_000,
              timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 4_000 },
            },
          },
          fragLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 10_000,
              maxLoadTimeMs: 45_000,
              timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 8_000 },
            },
          },
          startPosition: position !== null || startAt > 0 ? startAt : -1,
        })
        hls.current = instance
        instance.on(Hls.Events.MANIFEST_PARSED, (_event, manifest) => {
          const actual = manifest.levels.flatMap((level, index) => { const quality = resolutionQuality(level.width, level.height); return quality ? [{ quality, index, bitrate: level.bitrate }] : [] })
          setLevels(actual)
          const preferred = qualityLevelIndex(actual, sessionPreferences.quality ?? quality)
          if (preferred !== undefined) { instance.currentLevel = preferred; instance.autoLevelCapping = preferred }
        })
        instance.on(Hls.Events.LEVEL_SWITCHED, (_event, event) => {
          const level = instance.levels[event.level]
          if (level) setActualQuality(resolutionQuality(level.width, level.height))
        })
        instance.on(Hls.Events.ERROR, (_event, error) => {
          if (!error.fatal || !active) return
          if (error.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; instance.recoverMediaError() }
          else fail()
        })
        instance.loadSource(source.url); instance.attachMedia(v)
      } else if (source.format === 'mp4' || v.canPlayType('application/vnd.apple.mpegurl')) v.src = source.url
      else fail()
      startup.setEnabled(playRequested.current)
      // A source can die in the middle of an episode without ever reporting an error.
      const watchdog = setInterval(() => {
        const now = Date.now()
        const elapsed = Math.min(5, Math.max(0, (now - lastHealthAt) / 1000))
        lastHealthAt = now
        if (sourceStarted && !v.paused && !v.ended && !v.seeking) {
          if (Math.abs(v.currentTime - lastHealthPosition) < 0.05) healthStallSeconds += elapsed
          else healthPlaySeconds += elapsed
        }
        lastHealthPosition = v.currentTime
        if (sourceStarted && source.sourceKey && now >= nextHealthFlush) {
          nextHealthFlush = now + 5000
          const play = healthPlaySeconds, stall = healthStallSeconds
          healthPlaySeconds = 0; healthStallSeconds = 0
          void window.panda.sources.observe(source.sourceKey, play, stall).catch(() => {})
        }
        if (v.paused || v.ended || v.seeking || latest.current.error) {
          recoveryProgressFrom = undefined
          bufferSamples.current = []
          lastPosition = v.currentTime; alive(); return
        }
        const previousPosition = lastPosition
        const advanced = playbackProgress(previousPosition, v.currentTime, v.seeking)
        if (advanced !== undefined) { lastPosition = advanced; alive() }
        const rules = playbackRules.current
        // A decoded frame alone does not finish recovery: the replacement must keep advancing.
        if (failedCandidates.current.size && sourceHealthy.current && !buffering && lastPosition > previousPosition) {
          recoveryProgressFrom ??= lastPosition
          if (lastPosition - recoveryProgressFrom >= (rules?.buffer.playingRiseWindowSec ?? 5)) failedCandidates.current.clear()
        } else recoveryProgressFrom = undefined
        if (rules) {
          const sample = { at: now, position: v.currentTime, ...playbackBuffer(v.buffered, v.currentTime, v.duration) }
          bufferSamples.current = [...bufferSamples.current.filter(value => now - value.at <= 30_000), sample]
          const scene = sourceStarted ? bufferScene.current : 'startup'
          bufferScene.current = 'playing'
          const verdict = shouldTakeOver(scene, bufferSamples.current, rules.buffer)
          // A short HLS buffer can keep decoding at full speed. Give a waiting
          // playhead time to refill before spending an automatic switch.
          if (verdict.reason === 'stalled') { fail(); return }
          const waitingForRefill = buffering && latest.current.hasAlternative &&
            now - progressAt >= rules.buffer.playingRiseWindowSec * 1000
          // This is the one preventive switch that stays on a budget: the picture still
          // advances, and moving too eagerly would only make the player flap between sources.
          if (verdict.reason === 'low-buffer' && waitingForRefill && !failedCandidates.current.size && sourceHealthy.current && v.readyState >= 2 &&
            (playbackRules.current ? evaluateSwitch(switchEvents.current, now, playbackRules.current.budget).allowed : switchEvents.current.length < 2)) {
            switchEvents.current.push({ at: now, mode: 'auto' })
            retry(true)
            return
          }
        }
        if (sourceStarted && now - progressAt > (rules?.buffer.stallPositionSec ?? STALL_MS / 1000) * 1000) { alive(); fail() }
      }, 1000)
      const frameMonitor = setInterval(() => {
        if (!active || v.paused || v.ended || v.seeking || v.readyState < 2) { frameState = createFrameRateState(); return }
        try {
          const quality = v.getVideoPlaybackQuality()
          const result = sampleFrameRate(frameState, { at: Date.now(), totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames }, activeSpeed.current, requestedSpeed.current)
          frameState = result.state
          if (result.rate === activeSpeed.current) return
          const reduced = result.rate < activeSpeed.current
          activeSpeed.current = result.rate
          sessionPreferences.activeSpeed = result.rate
          v.defaultPlaybackRate = result.rate; v.playbackRate = result.rate
          setSpeed(result.rate)
          notify(fmt(reduced ? extra.speedReduced : extra.speedRestored, { speed: result.rate }))
          frameState = createFrameRateState()
        } catch { frameState = createFrameRateState() }
      }, 2000)
      detachMedia.current = () => {
        active = false; startup.finish(); clearInterval(watchdog); clearInterval(frameMonitor)
        clearTimeout(airPlayTimeout)
        if (changeAirPlayAddress.current === changeAddress) changeAirPlayAddress.current = undefined
        if (failCurrent.current === fail) failCurrent.current = undefined
        if (source.sourceKey && (healthPlaySeconds > 0 || healthStallSeconds > 0)) {
          void window.panda.sources.observe(source.sourceKey, healthPlaySeconds, healthStallSeconds).catch(() => {})
        }
        if (startupWatch.current === startup) startupWatch.current = null
        void save(v)
        if (handoffPending.current && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && handoff.current) {
          clearTimeout(handoffTimer.current)
          try {
            const canvas = document.createElement('canvas')
            const scale = Math.min(1, 1280 / v.videoWidth, 720 / v.videoHeight)
            canvas.width = Math.max(1, Math.floor(v.videoWidth * scale))
            canvas.height = Math.max(1, Math.floor(v.videoHeight * scale))
            canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height)
            handoff.current.src = canvas.toDataURL('image/jpeg', 0.78)
            handoff.current.setAttribute('data-visible', '')
          } catch { /* Some streams forbid snapshots; a failed capture does not interrupt playback. */ }
        }
        listeners.forEach(([name, listener]) => v.removeEventListener(name, listener))
        hls.current?.destroy(); hls.current = null
        v.pause(); v.removeAttribute('src'); v.load()
      }
    }
    void initialize().catch(error => {
      if (signal.aborted) return
      const reason = error instanceof Error ? error.message : ''
      if (source.sourceKey && ['frames-unavailable', 'alignment-media-unavailable', 'alignment-budget-exceeded',
        'duration-suspect', 'history-inconsistent', 'no-match', 'over-budget'].includes(reason)) {
        console.info('[alignment]', source.sourceKey, reason)
      }
      handoffPending.current = false
      bridgeActive.current = false
      setWaiting(false)
      if (sourceHealthy.current) { setReady(true); notify(extra.lineSwitchFailed) }
      // This line could not take over (its picture could not be verified, for one); keep
      // it out of the next automatic attempt and let the player try the remaining lines.
      else retry(true, undefined, source)
    })
    return () => controller.abort()
  }, [playback.data, playback.loading, playback.error])

  useEffect(() => {
    let active = true
    // Also asked when the first playback failed, so the error page can still offer the
    // other lines instead of only a retry of the same unavailable choice.
    void window.panda.data.sources(item.id, requested, episodeKey).then(value => { if (active) setLines(value) }, () => {})
    return () => { active = false }
  }, [item.id, requested, episodeKey, catalogueRevision, currentMedia, error])

  useEffect(() => {
    const v = video.current
    if (v && appleMobile) v.setAttribute('webkit-playsinline', 'true')
  }, [appleMobile])

  useEffect(() => () => clearTimeout(tapState.current.timer), [])

  const onVideoTap = (event: MouseEvent<HTMLVideoElement>) => {
    if (danmuOpen) { setDanmuOpen(false); return }
    if (!mobile) { play(); return }
    const now = Date.now()
    const bounds = localRect(event.currentTarget)
    const relX = bounds.width > 0 ? (localPoint(event.clientX, event.clientY).x - bounds.left) / bounds.width : 0.5
    const prev = tapState.current
    if (now - prev.time < 280) {
      clearTimeout(prev.timer)
      prev.time = 0
      if (relX < 0.34) {
        seekTo((video.current?.currentTime ?? time.position) - SEEK_STEP_SECONDS)
        showOsd('rewind', fmt(t.player.seconds, { n: SEEK_STEP_SECONDS }))
      } else if (relX > 0.66) {
        seekTo((video.current?.currentTime ?? time.position) + SEEK_STEP_SECONDS)
        showOsd('forward', fmt(t.player.seconds, { n: SEEK_STEP_SECONDS }))
      } else {
        play()
      }
      return
    }
    prev.time = now
    prev.x = relX
    clearTimeout(prev.timer)
    prev.timer = setTimeout(() => {
      if (idle) wake()
      else { clearTimeout(idleTimer.current); setIdle(true) }
    }, 260)
  }

  const ratio = (event: PointerEvent<HTMLElement>) => {
    const bounds = localRect(event.currentTarget)
    return bounds.width ? clamp((localPoint(event.clientX, event.clientY).x - bounds.left) / bounds.width) : 0
  }
  const Shell = embedded ? 'div' : 'main'
  const danmuPanel = danmuOpen ? <div className="danmu-pop" role="region" aria-label={extra.danmuSettings} data-embedded={dataAttr(embedded)} data-fullscreen={dataAttr(fullscreen)}>
    <div className="danmu-pop__head">
      <span className="danmu-pop__title">{extra.danmuSettings}</span>
      <span className="danmu-pop__status">
        {danmuLoading ? extra.danmuLoading : danmuData?.comments.length ? `${danmuData.platformLabel ?? ''} · ${fmt(extra.danmuCount, { n: danmuData.comments.length })}` : extra.danmuEmpty}
      </span>
      {mobile && <button type="button" className="icon-btn danmu-pop__close" aria-label={t.action.close} onClick={() => setDanmuOpen(false)}><Icon name="close" size="sm" /></button>}
    </div>
    <div className="danmu-pop__row">
      <span className="danmu-pop__label">{extra.danmuOpacity}</span>
      <input className="danmu-pop__range" type="range" min={20} max={100} step={5} value={Math.round(danmuOpacity * 100)} aria-label={extra.danmuOpacity} onChange={e => updateDanmuSetting({ danmuOpacity: Number(e.target.value) / 100 })} />
      <span className="danmu-pop__val">{Math.round(danmuOpacity * 100)}%</span>
    </div>
    <div className="danmu-pop__row">
      <span className="danmu-pop__label">{extra.danmuFontSize}</span>
      <div className="danmu-pop__chips">{[16, 20, 22, 26, 30].map(sz => <button key={sz} type="button" className="chip" aria-pressed={danmuFontSize === sz} onClick={() => updateDanmuSetting({ danmuFontSize: sz })}>{sz}</button>)}</div>
    </div>
    <div className="danmu-pop__row">
      <span className="danmu-pop__label">{extra.danmuArea}</span>
      <div className="danmu-pop__chips">{DANMU_AREAS.map(area => <button key={area} type="button" className="chip" aria-pressed={danmuArea === area} onClick={() => updateDanmuSetting({ danmuArea: area })}>{area === 0.25 ? extra.danmuAreaQuarter : area === 0.5 ? extra.danmuAreaHalf : area === 0.75 ? extra.danmuAreaThreeQuarter : extra.danmuAreaFull}</button>)}</div>
    </div>
    <div className="danmu-pop__row">
      <span className="danmu-pop__label">{extra.danmuSpeed}</span>
      <div className="danmu-pop__chips">{DANMU_SPEEDS.map(sp => <button key={sp} type="button" className="chip" aria-pressed={danmuSpeed === sp} onClick={() => updateDanmuSetting({ danmuSpeed: sp })}>{sp}×</button>)}</div>
    </div>
    <div className="danmu-pop__row">
      <span className="danmu-pop__label">{extra.danmuColor}</span>
      <div className="danmu-pop__chips">{DANMU_COLOR_MODES.map(mode => (
        <button key={mode} type="button" className="chip" aria-pressed={danmuColorMode === mode} onClick={() => updateDanmuSetting({ danmuColorMode: mode })}>
          {mode === 'colorful' && <span className="danmu-pop__swatch danmu-pop__swatch--colorful" aria-hidden="true" />}
          {mode === 'colorful' ? extra.danmuColorColorful : mode === 'original' ? extra.danmuColorOriginal : extra.danmuColorWhite}
        </button>
      ))}</div>
    </div>
    <div className="danmu-pop__row danmu-pop__row--col">
      <div className="danmu-pop__subhead">
        <span className="danmu-pop__label">{extra.danmuBlockWords}</span>
        <div className="danmu-pop__subhead-right">
          {blockedDanmuCount > 0 && <span className="danmu-pop__meta">{fmt(extra.danmuBlockedCount, { n: blockedDanmuCount })}</span>}
          {danmuBlockWords.length > 0 && <button type="button" className="danmu-pop__clear" onClick={clearDanmuBlockWords}>{extra.danmuBlockClear}</button>}
        </div>
      </div>
      <form className="danmu-pop__search" onSubmit={e => { e.preventDefault(); addDanmuBlockWords(danmuBlockInput) }}>
        <input className="danmu-pop__input" type="text" value={danmuBlockInput} maxLength={DANMU_MAX_BLOCK_WORD_LENGTH * 3} placeholder={extra.danmuBlockPlaceholder} aria-label={extra.danmuBlockWords} onChange={e => setDanmuBlockInput(e.target.value)} />
        <button type="submit" className="btn btn--sm">{extra.danmuBlockAdd}</button>
      </form>
      {danmuBlockWords.length > 0 && <div className="danmu-pop__tags">{danmuBlockWords.map(word => (
        <button key={word} type="button" className="chip danmu-pop__tag" aria-label={fmt(extra.danmuBlockRemove, { word })} onClick={() => removeDanmuBlockWord(word)}>
          <span>{word}</span>
          <span className="danmu-pop__tag-x" aria-hidden="true">×</span>
        </button>
      ))}</div>}
    </div>
    {danmuData && danmuData.candidates.length > 0 && <div className="danmu-pop__row danmu-pop__row--col">
      <span className="danmu-pop__label">{extra.danmuSource}</span>
      <div className="danmu-pop__sources">{danmuData.candidates.slice(0, 6).map(cand => (
        <button key={cand.id} type="button" className="chip" aria-pressed={danmuData.candidateId === cand.id} onClick={() => setDanmuQuery(q => ({ ...q, candidateId: cand.id, revision: q.revision + 1 }))}>
          {cand.platformLabel} · {cand.title.slice(0, 14)}{cand.year ? ` (${cand.year})` : ''}
        </button>
      ))}</div>
    </div>}
    <form className="danmu-pop__search" onSubmit={e => { e.preventDefault(); const kw = danmuKeyword.trim(); if (kw) setDanmuQuery(q => ({ keyword: kw, candidateId: undefined, revision: q.revision + 1 })) }}>
      <input className="danmu-pop__input" type="text" value={danmuKeyword} placeholder={extra.danmuSearchPlaceholder} aria-label={extra.danmuSearchPlaceholder} onChange={e => setDanmuKeyword(e.target.value)} />
      <button type="submit" className="btn btn--sm btn--primary">{extra.danmuRematch}</button>
    </form>
  </div> : null
  const appHost = embedded ? (root.current?.closest('.app') ?? document.body) : null
  const shade = <div className="player__shade" />
  const showingSourceNotice = sourceNotice === noticeKey && !error && !television
  return <Dialog.Root open={panelOpen} onOpenChange={setPanelOpen}><Shell className="player" ref={root} data-embedded={dataAttr(embedded)} data-mini={dataAttr(mini)} data-paused={dataAttr(paused)} data-waiting={dataAttr(busy && !error)} data-error={dataAttr(error)} data-idle={dataAttr(idle && !error && !busy)} onPointerDown={mobile ? undefined : wake} onFocus={wake} onKeyDown={wake}>
    <video className="player__video" ref={video} playsInline preload="auto" crossOrigin="anonymous" poster={embedded ? undefined : (item.backdrop ?? undefined)} onClick={onVideoTap} onDoubleClick={mobile ? undefined : toggleFullscreen} />
    <img className="player__handoff" ref={handoff} alt="" aria-hidden="true" />
    {mobile && shade}
    <DanmuOverlay videoRef={video} comments={danmuData?.comments} enabled={danmuEnabled && !error && !television} options={danmuOptions} mobile={mobile} mini={mini} avoidNotice={showingSourceNotice} />
    {!mobile && shade}
    {showingSourceNotice && <div className="player__source-notice" role="status" key={sourceNotice}>
      <div className="player__source-notice-pill" onAnimationEnd={() => setSourceNotice(undefined)}>
        <span className="player__source-notice-icon"><Icon name="alert" size="sm" /></span>
        <span>{extra.sourceAdNotice}</span>
      </div>
    </div>}
    <header className="player__top" inert={idle && !error && !busy} onPointerDown={mobile ? wake : undefined}>
      <IconButton name="arrow-left" className="icon-btn--lg" label={fullscreen && embedded ? t.player.exitFullscreen : t.action.back} shortcut={mobileFullscreen ? undefined : 'Esc'} onClick={leave} />
      <div className="player__heading"><span className="player__title" role="heading" aria-level={1} title={item.title}>{item.title}</span>{episodeHeading(item, episode) && <span className="player__ep">{episodeHeading(item, episode)}</span>}</div>
      {cast?.kind === 'dlna' && currentMedia && <DlnaCasting key={`${episode}:${currentMedia.url}`} bridge={cast} media={currentMedia} video={video} enabled={ready && !error} title={[item.title, episodeHeading(item, episode)].filter(Boolean).join(' · ')} notify={notify}
        onConnecting={value => { dlnaConnecting.current = value }} onStart={startCast} onPosition={value => {
          dlnaPosition.current = value
          if (Date.now() - savingAt.current >= HISTORY_SAVE_SECONDS * 1000) void save()
        }} onEnd={endCast} />}
      {cast?.kind === 'airplay' && currentMedia && <AirPlayCasting key={`${episode}:${currentMedia.url}`} bridge={cast} media={currentMedia} video={video} enabled={ready && !error && Boolean(changeAirPlayAddress.current)} readyUrl={airPlayReadyUrl}
        onUrl={(source, url) => changeAirPlayAddress.current?.(source, url)} />}
    </header>
    <div className="player__center">
      {television ? <div className="player__cast-status" role="status"><Icon name="cast" /><span>{fmt(extra.castPlayingOn, { name: television.name })}</span></div>
        : <>
          <button className="player__bigplay" aria-label={t.player.play} tabIndex={-1} onClick={play} disabled={!ready}><Icon name="play" /></button>
          {busy && !error && <span className="spinner" role="status" aria-label={extra.loading} />}
        </>}
      {!television && <div className="player__error empty" role="alert"><Icon name="alert" size="xl" /><p className="empty__text">{error ? errorText(error) : t.player.error}</p><button className="btn" onClick={() => retry()}>{t.action.retry}</button></div>}
    </div>
    <div className="osd" role="status" data-open={dataAttr(osd)}>{osd && <><Icon name={osd.name} /><span>{osd.text}</span></>}</div>
    <button className="btn btn--glass player__skip" data-open={dataAttr(!television && showSkipIntro(time.position, currentMedia ?? {}, state.settings) && upNext === null && !panelOpen)} onClick={() => { if (currentMedia?.intro) seekTo(currentMedia.intro.end) }}>{t.player.skipIntro}</button>
    <div className="upnext" data-open={dataAttr(upNext !== null && !panelOpen)}><div className="upnext__label">{upNext !== null && fmt(t.player.upNext, { n: upNext })}</div><div className="upnext__title">{upcoming !== undefined && episodeHeading(item, upcoming)}</div><div className="upnext__actions"><button className="btn btn--primary btn--sm" onClick={next}>{t.player.playNow}</button><button className="btn btn--ghost btn--sm" onClick={() => setCancelled(true)}>{t.action.cancel}</button></div></div>
    <div className="player__bottom" hidden={Boolean(television)} inert={Boolean(television) || (idle && !error && !busy)} onPointerDown={mobile ? wake : undefined}>
      <div className="seek" role="slider" tabIndex={ready ? 0 : -1} aria-label={t.player.seek} aria-disabled={!ready} aria-valuemin={0} aria-valuemax={time.duration} aria-valuenow={Math.floor(position)} aria-valuetext={clock(position)} data-dragging={dataAttr(dragPosition !== null)}
        style={{ '--p': (time.duration ? 100 * position / time.duration : 0) + '%', '--h': hover * 100 + '%' } as CSSProperties}
        onPointerDown={event => { if (!ready) return; event.currentTarget.setPointerCapture(event.pointerId); setDragPosition(ratio(event) * time.duration) }}
        onPointerMove={event => { const p = ratio(event); setHover(p); if (dragPosition !== null) setDragPosition(p * time.duration) }}
        onPointerUp={event => { if (dragPosition !== null) { seekTo(ratio(event) * time.duration); setDragPosition(null) } }}
        onPointerCancel={() => setDragPosition(null)}
        onKeyDown={event => {
          if (!ready || event.ctrlKey || event.metaKey || event.altKey) return
          const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? SEEK_STEP_SECONDS
            : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -SEEK_STEP_SECONDS
              : event.key === 'PageUp' ? SEEK_STEP_SECONDS * 6 : event.key === 'PageDown' ? -SEEK_STEP_SECONDS * 6 : 0
          if (!step && event.key !== 'Home' && event.key !== 'End') return
          event.preventDefault()
          seekTo(event.key === 'Home' ? 0 : event.key === 'End' ? time.duration : (video.current?.currentTime ?? time.position) + step)
          if (step) showOsd(step > 0 ? 'forward' : 'rewind', fmt(t.player.seconds, { n: Math.abs(step) }))
        }}>
        <div className="seek__track">{time.buffered.map((range, i) => <i className="seek__buffer" key={i} style={{ left: range.start / time.duration * 100 + '%', width: (range.end - range.start) / time.duration * 100 + '%' }} />)}<i className="seek__played" /></div><i className="seek__thumb" /><span className="seek__tip">{clock(hover * time.duration)}</span>
      </div>
      <div className="player__bar"><div className="player__group">
        <IconButton name={paused ? 'play' : 'pause'} className="player__play" label={paused ? t.player.play : t.player.pause} shortcut="Space" onClick={play} disabled={Boolean(error)} side="top" />
        {hasNext && !mini && <IconButton name="next" label={t.player.next} shortcut="N" onClick={next} side="top" />}
        <div className="player__volume"><IconButton name={volumeIcon(volume, muted)} label={level ? t.player.mute : t.player.unmute} shortcut="M" onClick={mute} side="top" />
          <Slider.Root className="slider" min={0} max={100} step={1} value={Math.round(level * 100)} onValueChange={value => setVolume(Number(value) / 100)} onValueCommitted={() => void saveVolume()}>
            <Slider.Control className="slider__control"><Slider.Track className="slider__track"><Slider.Indicator className="slider__range" /><Slider.Thumb className="slider__thumb" aria-label={t.player.volume} onKeyDown={event => {
              // Design steps: arrows move the volume by VOLUME_STEP; up/down also show the level.
              const direction = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0
              if (!direction || event.ctrlKey || event.metaKey || event.altKey) return
              event.preventDefault() // Base UI skips its own 1% step for prevented events
              setVolume(level + direction * VOLUME_STEP, event.key === 'ArrowUp' || event.key === 'ArrowDown')
            }} /></Slider.Track></Slider.Control>
          </Slider.Root>
        </div><div className="player__time"><time>{clock(position)}</time><span>{time.duration > 0 ? ' / ' + clock(time.duration) : ''}</span></div>
      </div><div className="player__group">
        {mini && <div className="player__mini-actions">
          <SelectMenu className="btn btn--ghost" label={t.player.speed} side="top" value={speed} items={SPEEDS.map(value => ({ value, label: speedLabel(value) }))} onChange={changeSpeed}>{speedButtonLabel(speed)}</SelectMenu>
          {choices.length > 1 && <SelectMenu className="btn btn--ghost" label={t.player.quality} side="top" value={actualQuality ?? currentMedia?.quality ?? quality} items={choices.map(value => ({ value, label: value }))} onChange={changeQuality}>{actualQuality ?? currentMedia?.quality ?? t.player.quality}</SelectMenu>}
          {lines && lines.list.length > 1 && <SelectMenu className="btn btn--ghost" label={extra.line} side="top" value={lines.current ?? ''} items={lines.list.map(entry => ({ value: entry.key, label: entry.name }))} onChange={changeLine}>{extra.line}</SelectMenu>}
        </div>}
        <div className="player__danmu-wrap">
          <IconButton name="subtitles" className={`player__danmu-btn${danmuEnabled ? ' player__danmu-btn--on' : ''}`} label={danmuEnabled ? extra.danmuOff : extra.danmuOn} shortcut="D" onClick={toggleDanmu} side="top" />
          <button type="button" className="btn btn--ghost player__danmu-cfg" aria-label={extra.danmuSettings} aria-expanded={danmuOpen} onClick={() => setDanmuOpen(v => !v)}>{extra.danmu}</button>
          {!embedded && danmuPanel}
        </div>
        {!mini && item.episodes && <Dialog.Trigger className="btn btn--ghost">{t.player.episodes}</Dialog.Trigger>}
        {!mini && <SelectMenu className="btn btn--ghost" label={t.player.speed} side="top" value={speed} items={SPEEDS.map(value => ({ value, label: speedLabel(value) }))} onChange={changeSpeed}>{speedButtonLabel(speed)}</SelectMenu>}
        {!mini && choices.length > 1 && <SelectMenu className="btn btn--ghost" label={t.player.quality} side="top" value={actualQuality ?? currentMedia?.quality ?? quality} items={choices.map(value => ({ value, label: value }))} onChange={changeQuality}>{actualQuality ?? currentMedia?.quality ?? t.player.quality}</SelectMenu>}
        {!mini && lines && lines.list.length > 1 && <SelectMenu className="btn btn--ghost" label={extra.line} side="top" value={lines.current ?? ''} items={lines.list.map(entry => ({ value: entry.key, label: entry.name }))} onChange={changeLine}>{extra.line}</SelectMenu>}
        {!embedded && document.pictureInPictureEnabled && <IconButton name="pip" label={t.player.pip} onClick={() => void pip()} disabled={!ready} side="top" />}
        {!mobileFullscreen && <IconButton name={fullscreen ? 'fullscreen-exit' : 'fullscreen'} label={fullscreen ? t.player.exitFullscreen : t.player.fullscreen} shortcut="F" onClick={toggleFullscreen} side="top" />}
      </div></div>
    </div>
    {embedded && danmuPanel && appHost && createPortal(<>
      {fullscreen && <div className="danmu-sheet__scrim" onClick={() => setDanmuOpen(false)} />}
      {danmuPanel}
    </>, appHost)}
    {item.episodes && <Dialog.Portal container={root}>
      <Dialog.Backdrop className="player__panel-scrim" />
      <Dialog.Popup className="player__panel player__panel--dialog" ref={panel} initialFocus={() => {
        const current = panel.current?.querySelector<HTMLElement>('[data-current]')
        current?.scrollIntoView({ block: 'center' })
        return current ?? panelClose.current ?? true
      }}>
        <div className="player__panel-head">
          <div className="player__panel-heading">
            <Dialog.Title className="player__panel-title">{t.player.episodes}</Dialog.Title>
            {embedded && item.episodes ? <span className="player__panel-count">{fmt(extra.totalEpisodes, { n: item.episodes, unit: item.unit ?? extra.episodeUnit })}</span> : null}
          </div>
          <Dialog.Close ref={panelClose} className="icon-btn" aria-label={t.action.close}><Icon name="close" /></Dialog.Close>
        </div>
        {activePanelRange && <EpisodeRangeBar ranges={panelRanges} activeFrom={activePanelRange.from} onSelect={setPanelRangeFrom} />}
        <div className="player__panel-body"><div className={item.episodeTitles?.length ? 'eplist' : 'eps'} key={activePanelRange?.from ?? 1}><EpisodeCells item={item} current={episode} from={activePanelRange?.from} to={activePanelRange?.to} replace={!onSelectEpisode} onSelect={onSelectEpisode ? (ep, key) => { setPanelOpen(false); onSelectEpisode(ep, key) } : undefined} /></div></div>
      </Dialog.Popup>
    </Dialog.Portal>}
  </Shell></Dialog.Root>
}
