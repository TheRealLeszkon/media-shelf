import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadWithResume } from '../archive/archive'
import { OfflineError, StallError, trackedFetch, type FetchFn } from './errors'

/**
 * A fetch whose body delivers `chunks` chunks every `everyMs`, then (optionally) goes silent. Like undici, aborting
 * the request signal errors the body stream.
 */
function slowFetch(opts: { chunks: number; everyMs: number; stallAfter?: number; headersDelayMs?: number }): FetchFn {
  return async (_url, init) => {
    const signal = init?.signal
    if (opts.headersDelayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.headersDelayMs)
        signal?.addEventListener('abort', () => {
          clearTimeout(t)
          reject(signal.reason)
        })
      })
    }
    let sent = 0
    let timer: NodeJS.Timeout | undefined
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          try {
            ctrl.error(signal.reason)
          } catch {
            // already closed
          }
        })
        const tick = () => {
          if (opts.stallAfter !== undefined && sent >= opts.stallAfter) return // goes silent, never closes
          if (sent >= opts.chunks) {
            ctrl.close()
            return
          }
          ctrl.enqueue(new Uint8Array(10).fill(sent))
          sent++
          timer = setTimeout(tick, opts.everyMs)
        }
        timer = setTimeout(tick, opts.everyMs)
      }
    })
    return new Response(body, { status: 200, headers: { 'content-length': String(opts.chunks * 10) } })
  }
}

function reporter() {
  const r = { failures: 0, successes: 0, reportFailure: () => void r.failures++, reportSuccess: () => void r.successes++ }
  return r
}

describe('trackedFetch timeouts', () => {
  it('applies the timeout to the headers only: a body that keeps flowing past it is not cut', async () => {
    const rep = reporter()
    // Headers timeout 60 ms; the body takes ~300 ms in total but never pauses for more than 20 ms.
    const f = trackedFetch(slowFetch({ chunks: 15, everyMs: 20 }), rep, { headersTimeoutMs: 60, stallTimeoutMs: 150 })
    const res = await f('https://archive.test/file')
    const buf = new Uint8Array(await res.arrayBuffer())
    expect(buf.byteLength).toBe(150)
    expect(rep.failures).toBe(0)
  })

  it('still times out when the headers never arrive, and marks the app offline', async () => {
    const rep = reporter()
    const f = trackedFetch(slowFetch({ chunks: 1, everyMs: 5, headersDelayMs: 500 }), rep, { headersTimeoutMs: 40 })
    await expect(f('https://archive.test/file')).rejects.toBeInstanceOf(OfflineError)
    expect(rep.failures).toBe(1)
  })

  it('fails a stalled body with StallError and does not report the app offline', async () => {
    const rep = reporter()
    const f = trackedFetch(slowFetch({ chunks: 10, everyMs: 10, stallAfter: 3 }), rep, { headersTimeoutMs: 1000, stallTimeoutMs: 80 })
    const res = await f('https://archive.test/file')
    const started = Date.now()
    await expect(res.arrayBuffer()).rejects.toBeInstanceOf(StallError)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(rep.failures).toBe(0)
  })

  it('a caller abort still aborts the body', async () => {
    const rep = reporter()
    const ac = new AbortController()
    const f = trackedFetch(slowFetch({ chunks: 100, everyMs: 10 }), rep, { headersTimeoutMs: 1000, stallTimeoutMs: 1000 })
    const res = await f('https://archive.test/file', { signal: ac.signal })
    setTimeout(() => ac.abort('cancel'), 30)
    await expect(res.arrayBuffer()).rejects.toBeDefined()
    expect(rep.failures).toBe(0)
  })
})

describe('downloadWithResume through trackedFetch', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ms-net-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('completes a download that takes longer than the headers timeout', async () => {
    const f = trackedFetch(slowFetch({ chunks: 12, everyMs: 20 }), reporter(), { headersTimeoutMs: 50, stallTimeoutMs: 200 })
    const dest = join(dir, 'ms-job.dl.mp3')
    const r = await downloadWithResume(f, 'https://archive.test/file', dest)
    expect(r.bytes).toBe(120)
    expect(readFileSync(dest).byteLength).toBe(120)
  })

  it('surfaces a stall as StallError (not OfflineError), keeping the partial file for resume', async () => {
    const f = trackedFetch(slowFetch({ chunks: 10, everyMs: 5, stallAfter: 4 }), reporter(), { headersTimeoutMs: 1000, stallTimeoutMs: 60 })
    const dest = join(dir, 'ms-job.dl.mp3')
    await expect(downloadWithResume(f, 'https://archive.test/file', dest)).rejects.toBeInstanceOf(StallError)
    expect(readFileSync(dest).byteLength).toBe(40)
  })
})
