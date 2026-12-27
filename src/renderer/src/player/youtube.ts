// Lazy loader for the YouTube IFrame API (design D3: loaded on first YouTube play, never at startup)
// and the iframe factory that applies the Error 153 fix from design D2.

export interface YTPlayer {
  loadVideoById(videoId: string): void
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  destroy(): void
}

export interface YTPlayerEvent {
  data: number
  target: YTPlayer
}

export interface YTPlayerOptions {
  playerVars?: Record<string, string | number>
  events?: {
    onReady?: (e: YTPlayerEvent) => void
    onStateChange?: (e: YTPlayerEvent) => void
    onError?: (e: YTPlayerEvent) => void
  }
}

export interface YTNamespace {
  loaded?: number
  Player: new (el: HTMLElement | string, opts: YTPlayerOptions) => YTPlayer
}

declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

export const YT_STATE = { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const

/** IFrame API error codes meaning the owner disabled embedding. */
export const YT_NOT_EMBEDDABLE = new Set([101, 150])

/**
 * Error 153: YouTube couldn't verify the embedding app (missing/rejected Referer). Design D2 exists to prevent it,
 * so it is reported separately (and logged) rather than blamed on the video's owner.
 */
export const YT_ERROR_153 = 153

export const IFRAME_API_SRC = 'https://www.youtube.com/iframe_api'

let pending: Promise<YTNamespace> | null = null

export function loadYouTubeApi(): Promise<YTNamespace> {
  const ready = window.YT
  if (ready?.Player && ready.loaded !== 0) return Promise.resolve(ready)
  if (pending) return pending
  pending = new Promise<YTNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      previous?.()
      if (window.YT) resolve(window.YT)
      else reject(new Error('YouTube player failed to load'))
    }
    const script = document.createElement('script')
    script.src = IFRAME_API_SRC
    script.async = true
    script.onerror = () => {
      pending = null
      script.remove()
      reject(new Error('YouTube player failed to load'))
    }
    document.head.appendChild(script)
  })
  return pending
}

/** Test hook: forget a pending load. */
export function resetYouTubeApiForTests(): void {
  pending = null
}

export function embedUrl(videoId: string, origin: string = window.location.origin): string {
  const params = new URLSearchParams({
    enablejsapi: '1',
    autoplay: '1',
    playsinline: '1',
    rel: '0',
    origin
  })
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`
}

/**
 * Creates the iframe ourselves so the referrer policy is in place for the very first request
 * (the IFrame API would otherwise create it without one); the API then attaches to it.
 */
export function createYouTubeIframe(videoId: string): HTMLIFrameElement {
  const iframe = document.createElement('iframe')
  iframe.className = 'player__iframe'
  iframe.title = 'YouTube video player'
  iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
  iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen')
  iframe.setAttribute('allowfullscreen', '')
  iframe.src = embedUrl(videoId)
  return iframe
}
