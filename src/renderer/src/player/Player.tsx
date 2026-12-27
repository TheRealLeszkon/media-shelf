// Design D3: ONE persistent player host at the app root, outside section routing.
// The host holds either the YouTube iframe or a native <video> element (which also plays audio).
// Large vs. mini is decided only by CSS position/size: the iframe is never moved in the DOM,
// so playback continues without reloading when the user switches sections.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { mediaUrl, type MediaKind, type PlayRequest } from '@shared/types'
import { useApi } from '../api/client'
import { useApp, type Section } from '../state/app'
import { createYouTubeIframe, loadYouTubeApi, YT_ERROR_153, YT_NOT_EMBEDDABLE, YT_STATE, type YTPlayer } from './youtube'
import { IconClose, IconExpand, IconPause, IconPlay } from '../components/Icons'

export interface NowPlaying {
  request: PlayRequest
  /** Section where playback started; the large player lives there. */
  origin: Section
  kind: MediaKind
  poster?: string
}

export type PlayerStatus = 'loading' | 'ready' | 'not_embeddable' | 'unverified_app' | 'unavailable' | 'load_failed'

export interface PlayOptions {
  origin: Section
  kind?: MediaKind
  poster?: string
}

export interface PlayerApi {
  current: NowPlaying | null
  playing: boolean
  status: PlayerStatus
  /** Current layout, or null when nothing is loaded. */
  mode: 'large' | 'mini' | null
  play(request: PlayRequest, opts: PlayOptions): void
  toggle(): void
  close(): void
  expand(): void
  registerAnchor(section: Section, el: HTMLElement | null): void
}

const PlayerContext = createContext<PlayerApi | null>(null)

export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext)
  if (!ctx) throw new Error('usePlayer outside PlayerProvider')
  return ctx
}

export function isSamePlay(a: PlayRequest | undefined, b: PlayRequest): boolean {
  if (!a || a.media !== b.media) return false
  return a.media === 'youtube' ? a.videoId === (b as typeof a).videoId : a.libraryItemId === (b as typeof a).libraryItemId
}

/** Placeholder rendered by a section where the large player should appear. The host is positioned over it. */
export function PlayerAnchor({ section }: { section: Section }) {
  const { current, registerAnchor } = usePlayer()
  const ref = useCallback((el: HTMLDivElement | null) => registerAnchor(section, el), [registerAnchor, section])
  if (!current || current.origin !== section) return null
  return (
    <div className="player-anchor" ref={ref} aria-hidden="true">
      <div className="player-anchor__stage" />
      <div className="player-anchor__bar" />
    </div>
  )
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const api = useApi()
  const app = useApp()
  const [current, setCurrent] = useState<NowPlaying | null>(null)
  const [playing, setPlaying] = useState(false)
  const [status, setStatus] = useState<PlayerStatus>('ready')
  const [anchors, setAnchors] = useState<Partial<Record<Section, HTMLElement>>>({})

  const hostRef = useRef<HTMLDivElement>(null)
  const ytContainerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const ytRef = useRef<YTPlayer | null>(null)
  const ytReadyRef = useRef(false)
  const ytPendingRef = useRef<string | null>(null)
  const playTokenRef = useRef(0)
  const currentRef = useRef<NowPlaying | null>(null)
  currentRef.current = current

  const stopLocal = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    v.pause()
    if (v.hasAttribute('src')) {
      v.removeAttribute('src')
      v.load()
    }
  }, [])

  const stopYouTube = useCallback(() => {
    ytPendingRef.current = null
    if (ytRef.current && ytReadyRef.current) ytRef.current.stopVideo()
  }, [])

  const play = useCallback(
    (request: PlayRequest, opts: PlayOptions) => {
      const token = ++playTokenRef.current
      const next: NowPlaying = {
        request,
        origin: opts.origin,
        kind: opts.kind ?? 'video',
        poster: opts.poster ?? (request.media === 'youtube' ? request.thumbnailUrl : undefined)
      }
      void api.invoke('history:recordPlay', request).catch(() => undefined)
      setCurrent(next)
      setPlaying(false)
      if (request.media === 'local') {
        // Single active player: stop YouTube before starting the local file.
        stopYouTube()
        setStatus('ready')
        return
      }
      stopLocal()
      setStatus('loading')
      loadYouTubeApi().then(
        (YT) => {
          if (token !== playTokenRef.current) return
          if (ytRef.current) {
            if (ytReadyRef.current) ytRef.current.loadVideoById(request.videoId)
            else ytPendingRef.current = request.videoId
            return
          }
          const container = ytContainerRef.current
          if (!container) return
          const iframe = createYouTubeIframe(request.videoId)
          container.replaceChildren(iframe)
          ytReadyRef.current = false
          ytRef.current = new YT.Player(iframe, {
            playerVars: { origin: window.location.origin, autoplay: 1, playsinline: 1, rel: 0 },
            events: {
              onReady: (e) => {
                ytReadyRef.current = true
                const pendingId = ytPendingRef.current
                ytPendingRef.current = null
                if (pendingId) e.target.loadVideoById(pendingId)
                else if (currentRef.current?.request.media === 'youtube') e.target.playVideo()
                setStatus((s) => (s === 'loading' ? 'ready' : s))
              },
              onStateChange: (e) => {
                if (currentRef.current?.request.media !== 'youtube') return
                if (e.data === YT_STATE.PLAYING) {
                  setPlaying(true)
                  setStatus('ready')
                } else if (e.data === YT_STATE.PAUSED || e.data === YT_STATE.ENDED) {
                  setPlaying(false)
                }
              },
              onError: (e) => {
                setPlaying(false)
                if (e.data === YT_ERROR_153) {
                  // A regression of the D2 Referer fix: make it visible in the logs, not only to the user.
                  console.error('YouTube player error 153: the embed was refused because YouTube could not verify the app (Referer). See design D2.')
                  setStatus('unverified_app')
                  return
                }
                setStatus(YT_NOT_EMBEDDABLE.has(e.data) ? 'not_embeddable' : 'unavailable')
              }
            }
          })
        },
        () => {
          if (token === playTokenRef.current) setStatus('load_failed')
        }
      )
    },
    [api, stopLocal, stopYouTube]
  )

  // Start the local file once the <video> element reflects the new item.
  useEffect(() => {
    const v = videoRef.current
    if (!v || current?.request.media !== 'local') return
    v.src = mediaUrl('item', current.request.libraryItemId)
    const p = v.play() as Promise<void> | undefined
    p?.catch?.(() => setPlaying(false))
  }, [current])

  const toggle = useCallback(() => {
    const c = currentRef.current
    if (!c) return
    if (c.request.media === 'youtube') {
      const yt = ytRef.current
      if (!yt || !ytReadyRef.current) return
      if (playing) yt.pauseVideo()
      else yt.playVideo()
      setPlaying(!playing)
    } else {
      const v = videoRef.current
      if (!v) return
      if (v.paused) {
        const p = v.play() as Promise<void> | undefined
        p?.catch?.(() => undefined)
      } else v.pause()
    }
  }, [playing])

  const close = useCallback(() => {
    playTokenRef.current++
    stopYouTube()
    stopLocal()
    setCurrent(null)
    setPlaying(false)
    setStatus('ready')
  }, [stopLocal, stopYouTube])

  const { navigate } = app
  const expand = useCallback(() => {
    const c = currentRef.current
    if (c) navigate(c.origin)
  }, [navigate])

  const registerAnchor = useCallback((section: Section, el: HTMLElement | null) => {
    setAnchors((prev) => {
      if ((prev[section] ?? null) === el) return prev
      const next = { ...prev }
      if (el) next[section] = el
      else delete next[section]
      return next
    })
  }, [])

  // Connection loss during YouTube playback: remember whether it was playing and resume on reconnect.
  const lostConnection = current?.request.media === 'youtube' && app.connectivity === 'offline'
  const resumeOnReconnectRef = useRef(false)
  const playingRef = useRef(playing)
  playingRef.current = playing
  useEffect(() => {
    if (lostConnection) {
      resumeOnReconnectRef.current = resumeOnReconnectRef.current || playingRef.current
    } else if (resumeOnReconnectRef.current) {
      resumeOnReconnectRef.current = false
      if (ytRef.current && ytReadyRef.current && currentRef.current?.request.media === 'youtube') ytRef.current.playVideo()
    }
  }, [lostConnection])

  const anchorEl = current ? anchors[current.origin] : undefined
  const large = !!current && app.section === current.origin && !!anchorEl

  // Position the host over the anchor. Styles are written directly so scrolling/resizing never re-renders React.
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const clear = () => {
      host.style.top = ''
      host.style.left = ''
      host.style.width = ''
      host.style.height = ''
    }
    if (!large || !anchorEl) {
      clear()
      return
    }
    let raf = 0
    const measure = () => {
      raf = 0
      const r = anchorEl.getBoundingClientRect()
      host.style.top = `${r.top}px`
      host.style.left = `${r.left}px`
      host.style.width = `${r.width}px`
      host.style.height = `${r.height}px`
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure)
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    ro?.observe(anchorEl)
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
    }
  }, [large, anchorEl, app.section])

  const value = useMemo<PlayerApi>(
    () => ({ current, playing, status, mode: current ? (large ? 'large' : 'mini') : null, play, toggle, close, expand, registerAnchor }),
    [current, playing, status, large, play, toggle, close, expand, registerAnchor]
  )

  const media = current?.request.media
  const videoId = current?.request.media === 'youtube' ? current.request.videoId : null
  const openInBrowser = () => {
    if (videoId) void api.invoke('app:openExternal', `https://www.youtube.com/watch?v=${videoId}`)
  }

  let overlay: ReactNode = null
  if (current && media === 'youtube') {
    if (status === 'unverified_app') {
      overlay = (
        <div className="player__overlay" role="alert">
          <p className="player__overlay-title">YouTube couldn't verify this app (error 153). Open in browser instead?</p>
          <button type="button" className="btn btn--primary" onClick={openInBrowser}>
            Open in browser
          </button>
        </div>
      )
    } else if (status === 'not_embeddable' || status === 'unavailable') {
      overlay = (
        <div className="player__overlay" role="alert">
          <p className="player__overlay-title">
            {status === 'not_embeddable' ? "This video can't be played in the app." : "This video isn't available to play."}
          </p>
          {status === 'not_embeddable' && <p>Its owner doesn't allow playback outside YouTube.</p>}
          <button type="button" className="btn btn--primary" onClick={openInBrowser}>
            Open in browser
          </button>
        </div>
      )
    } else if (lostConnection) {
      overlay = (
        <div className="player__overlay" role="status">
          <p className="player__overlay-title">Connection lost.</p>
          <p>Playback will resume when the app is back online.</p>
        </div>
      )
    } else if (status === 'load_failed') {
      overlay = (
        <div className="player__overlay" role="alert">
          <p className="player__overlay-title">The YouTube player couldn't load.</p>
          <p>Check your internet connection and try again.</p>
        </div>
      )
    }
  }

  return (
    <PlayerContext.Provider value={value}>
      {children}
      <div
        ref={hostRef}
        className={`player ${large ? 'player--large' : 'player--mini'}`}
        data-testid="player-host"
        data-mode={large ? 'large' : 'mini'}
        data-media={media ?? 'none'}
        hidden={!current}
        role="region"
        aria-label={large ? 'Player' : 'Mini player'}
      >
        <div className="player__stage">
          <div ref={ytContainerRef} className="player__yt" hidden={media !== 'youtube'} />
          <video
            ref={videoRef}
            className={`player__video${current?.kind === 'audio' ? ' player__video--audio' : ''}`}
            hidden={media !== 'local'}
            controls={large}
            playsInline
            poster={media === 'local' ? current?.poster : undefined}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
          {overlay}
        </div>
        <div className="player__bar">
          <div className="player__title" title={current?.request.title}>
            {current?.request.title}
          </div>
          <div className="player__controls">
            <button type="button" className="icon-btn" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'}>
              {playing ? <IconPause /> : <IconPlay />}
            </button>
            {!large && (
              <button type="button" className="icon-btn" onClick={expand} aria-label="Expand player" title="Expand player">
                <IconExpand />
              </button>
            )}
            <button type="button" className="icon-btn" onClick={close} aria-label="Close player" title="Close player">
              <IconClose />
            </button>
          </div>
        </div>
      </div>
    </PlayerContext.Provider>
  )
}
