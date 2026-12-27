import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isConnectionError, OfflineError, trackedFetch, type FetchFn } from '../net/errors'
import { ConnectivityMonitor, httpProbe, PROBE_URL, STARTUP_PROBE_TIMEOUT_MS } from './monitor'

/** A fake network: `internet` toggles whether hosts beyond the LAN answer. */
class FakeNetwork {
  internet = true
  calls: string[] = []
  fetch: FetchFn = async (url) => {
    this.calls.push(url)
    if (!this.internet) {
      const cause = Object.assign(new Error('getaddrinfo ENOTFOUND www.googleapis.com'), { code: 'ENOTFOUND' })
      throw new TypeError('fetch failed', { cause })
    }
    if (url === PROBE_URL) return new Response(null, { status: 204 })
    return new Response('{}', { status: 200 })
  }
}

describe('ConnectivityMonitor', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('goes offline on Wi-Fi without internet when a search request fails to connect', async () => {
    const net = new FakeNetwork()
    const monitor = new ConnectivityMonitor(httpProbe(net.fetch))
    const changes: string[] = []
    monitor.onChange((s) => changes.push(s))
    const search = trackedFetch(net.fetch, monitor)

    net.internet = false // OS still reports Wi-Fi as connected; only real requests reveal the truth
    await expect(search('https://www.googleapis.com/youtube/v3/search')).rejects.toBeInstanceOf(OfflineError)
    expect(monitor.state).toBe('offline')
    expect(changes).toEqual(['offline'])
  })

  it('restores online within 10 s of the connection returning, probing every 5 s', async () => {
    const net = new FakeNetwork()
    const monitor = new ConnectivityMonitor(httpProbe(net.fetch))
    net.internet = false
    monitor.reportFailure()
    expect(monitor.state).toBe('offline')

    await vi.advanceTimersByTimeAsync(5000)
    expect(net.calls.filter((c) => c === PROBE_URL)).toHaveLength(1)
    expect(monitor.state).toBe('offline')

    // Connection returns just after a probe: the next probe (≤5 s later) must flip the state.
    net.internet = true
    const returnedAt = Date.now()
    await vi.advanceTimersByTimeAsync(5000)
    expect(monitor.state).toBe('online')
    expect(Date.now() - returnedAt).toBeLessThanOrEqual(10_000)

    // Probing stops once online.
    const probes = net.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(net.calls.length).toBe(probes)
  })

  it('treats OS events as probe triggers only', async () => {
    const net = new FakeNetwork()
    const monitor = new ConnectivityMonitor(httpProbe(net.fetch))
    net.internet = false
    monitor.osSignal() // "OS says online" -> probe -> actually offline
    await vi.advanceTimersByTimeAsync(0)
    expect(monitor.state).toBe('offline')
    net.internet = true
    monitor.osSignal()
    await vi.advanceTimersByTimeAsync(0)
    expect(monitor.state).toBe('online')
  })

  it('treats a captive portal answering 200 as offline', async () => {
    const portal: FetchFn = async () => new Response('<html>login</html>', { status: 200 })
    const monitor = new ConnectivityMonitor(httpProbe(portal))
    expect(await monitor.check()).toBe('offline')
  })

  it('shares one probe between concurrent checks and reports the startup state', async () => {
    const probe = vi.fn(async () => false)
    const monitor = new ConnectivityMonitor(probe)
    await Promise.all([monitor.check(), monitor.check()])
    expect(probe).toHaveBeenCalledTimes(1)
    const started = monitor.start()
    expect(await monitor.whenInitialized(1000)).toBe('offline')
    await started
  })

  it('uses the shorter startup probe for the startup state, and the regular probe afterwards', async () => {
    const regular = vi.fn(async () => true)
    const startup = vi.fn(async () => false)
    const monitor = new ConnectivityMonitor(regular, { startupProbe: startup, timers: { setInterval: () => 1, clearInterval: () => undefined } })
    expect(await monitor.start()).toBe('offline')
    expect(startup).toHaveBeenCalledTimes(1)
    expect(regular).not.toHaveBeenCalled()
    expect(await monitor.check()).toBe('online')
    monitor.stop()
  })

  it('the startup probe gives up after 1.5 s', async () => {
    const hanging: FetchFn = (_url, init) =>
      new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
    expect(STARTUP_PROBE_TIMEOUT_MS).toBe(1500)
    const t0 = Date.now()
    expect(await httpProbe(hanging, 50)()).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('any HTTP response counts as online, even an error status', async () => {
    const monitor = new ConnectivityMonitor(async () => false)
    monitor.reportFailure()
    const f = trackedFetch(async () => new Response('quota', { status: 403 }), monitor)
    expect((await f('https://x')).status).toBe(403)
    expect(monitor.state).toBe('online')
    monitor.stop()
  })
})

describe('isConnectionError', () => {
  it('classifies transport failures only', () => {
    expect(isConnectionError(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))).toBe(true)
    expect(isConnectionError(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(true)
    expect(isConnectionError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(true)
    expect(isConnectionError(new SyntaxError('Unexpected token'))).toBe(false)
    expect(isConnectionError(new Error('HTTP 500'))).toBe(false)
  })
})
