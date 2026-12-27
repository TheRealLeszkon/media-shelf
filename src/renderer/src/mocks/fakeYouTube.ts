// Stand-in for the YouTube IFrame API used by tests and the browser preview.
// It attaches to the iframe the app created (as the real API does) and lets tests drive state/errors.
import type { YTNamespace, YTPlayer, YTPlayerOptions } from '../player/youtube'
import { YT_STATE } from '../player/youtube'

export class FakeYTPlayer implements YTPlayer {
  static instances: FakeYTPlayer[] = []
  readonly el: HTMLElement
  readonly opts: YTPlayerOptions
  videoId: string | null
  state: number = YT_STATE.CUED
  calls: string[] = []

  constructor(el: HTMLElement | string, opts: YTPlayerOptions) {
    this.el = typeof el === 'string' ? document.getElementById(el)! : el
    this.opts = opts
    const src = this.el.getAttribute('src') ?? ''
    this.videoId = /\/embed\/([^?]+)/.exec(src)?.[1] ?? null
    FakeYTPlayer.instances.push(this)
    queueMicrotask(() => opts.events?.onReady?.({ data: 0, target: this }))
  }

  private setState(state: number) {
    this.state = state
    this.opts.events?.onStateChange?.({ data: state, target: this })
  }

  loadVideoById(videoId: string) {
    this.calls.push(`load:${videoId}`)
    this.videoId = videoId
    this.setState(YT_STATE.PLAYING)
  }
  playVideo() {
    this.calls.push('play')
    this.setState(YT_STATE.PLAYING)
  }
  pauseVideo() {
    this.calls.push('pause')
    this.setState(YT_STATE.PAUSED)
  }
  stopVideo() {
    this.calls.push('stop')
    this.setState(YT_STATE.ENDED)
  }
  destroy() {
    this.calls.push('destroy')
  }
  /** Simulates an IFrame API error (101/150 = embedding disabled). */
  fail(code: number) {
    this.opts.events?.onError?.({ data: code, target: this })
  }
}

export function installFakeYouTube(): YTNamespace {
  FakeYTPlayer.instances = []
  const ns: YTNamespace = { loaded: 1, Player: FakeYTPlayer }
  window.YT = ns
  return ns
}

export function uninstallFakeYouTube(): void {
  delete window.YT
  delete window.onYouTubeIframeAPIReady
}
