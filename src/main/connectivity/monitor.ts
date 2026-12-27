import type { Connectivity } from '@shared/types'
import type { FetchFn, NetworkReporter } from '../net/errors'

// Main-process connectivity state (task 4.1, design D8).
// - Goes offline when a real request fails at the connection level (reportFailure).
// - While offline, probes every 5 s and goes online on the first success (meets the 10 s target).
// - OS signals only trigger an immediate probe (osSignal); they are never trusted directly.

export const PROBE_URL = 'https://www.gstatic.com/generate_204'
/** The startup probe decides Search vs Library, so it gives up sooner than the regular 4 s probe. */
export const STARTUP_PROBE_TIMEOUT_MS = 1500

export interface Timers {
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const realTimers: Timers = {
  setInterval: (fn, ms) => {
    const h = setInterval(fn, ms)
    h.unref?.()
    return h
  },
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout)
}

/** Probe that succeeds only on HTTP 204, so captive portals that answer 200 with a login page count as offline. */
export function httpProbe(fetchFn: FetchFn, timeoutMs = 4000, url = PROBE_URL): () => Promise<boolean> {
  return async () => {
    try {
      const res = await fetchFn(url, { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
      return res.status === 204
    } catch {
      return false
    }
  }
}

export class ConnectivityMonitor implements NetworkReporter {
  private current: Connectivity = 'online'
  private timer: unknown = null
  private listeners = new Set<(state: Connectivity) => void>()
  private inflight: Promise<Connectivity> | null = null
  private initial: Promise<Connectivity> | null = null

  constructor(
    private readonly probe: () => Promise<boolean>,
    private readonly opts: { intervalMs?: number; timers?: Timers; startupProbe?: () => Promise<boolean> } = {}
  ) {}

  get state(): Connectivity {
    return this.current
  }

  onChange(listener: (state: Connectivity) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Runs the startup probe. `whenInitialized` resolves once it is done. */
  start(): Promise<Connectivity> {
    this.initial ??= this.opts.startupProbe
      ? this.opts.startupProbe().then((okay) => {
          this.set(okay ? 'online' : 'offline')
          return this.current
        })
      : this.check()
    return this.initial
  }

  /** Resolves with the state after the startup probe, or the current state if it takes longer than `maxWaitMs`. */
  async whenInitialized(maxWaitMs: number): Promise<Connectivity> {
    if (!this.initial) return this.current
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<Connectivity>((resolve) => {
      timer = setTimeout(() => resolve(this.current), maxWaitMs)
    })
    try {
      return await Promise.race([this.initial, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  reportFailure(): void {
    this.set('offline')
  }

  reportSuccess(): void {
    this.set('online')
  }

  /** Probes now (the "Try again" button, OS network events). Concurrent calls share one probe. */
  check(): Promise<Connectivity> {
    this.inflight ??= this.probe()
      .then((okay) => {
        this.set(okay ? 'online' : 'offline')
        return this.current
      })
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }

  /** An OS online/offline/resume event: probe, never trust it directly. */
  osSignal(): void {
    void this.check()
  }

  stop(): void {
    this.stopProbing()
    this.listeners.clear()
  }

  private set(next: Connectivity): void {
    if (next === 'offline') this.startProbing()
    else this.stopProbing()
    if (next === this.current) return
    this.current = next
    for (const l of this.listeners) l(next)
  }

  private startProbing(): void {
    if (this.timer !== null) return
    const timers = this.opts.timers ?? realTimers
    this.timer = timers.setInterval(() => void this.check(), this.opts.intervalMs ?? 5000)
  }

  private stopProbing(): void {
    if (this.timer === null) return
    ;(this.opts.timers ?? realTimers).clearInterval(this.timer)
    this.timer = null
  }
}
