// Classifies network failures (design D8): only connection-level failures mean "offline".
// Any HTTP response, even an error status, proves the internet is reachable.

const CONNECTION_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'EPIPE',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NETWORK_CHANGED',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_NETWORK_ACCESS_DENIED',
  'ERR_PROXY_CONNECTION_FAILED'
])

export function isConnectionError(err: unknown): boolean {
  let cur: unknown = err
  for (let depth = 0; cur && depth < 5; depth++) {
    const e = cur as { name?: string; code?: string; message?: string; cause?: unknown }
    if (e.name === 'TimeoutError') return true
    if (e.code && CONNECTION_CODES.has(e.code)) return true
    if (typeof e.message === 'string') {
      for (const code of CONNECTION_CODES) if (e.message.includes(code)) return true
    }
    cur = e.cause
  }
  // undici's generic "fetch failed" without a recognisable cause is still a transport failure.
  const top = err as { name?: string; message?: string }
  return top?.name === 'TypeError' && top.message === 'fetch failed'
}

export class OfflineError extends Error {
  constructor(cause?: unknown) {
    super('offline', { cause })
    this.name = 'OfflineError'
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

export interface NetworkReporter {
  reportFailure(): void
  reportSuccess(): void
}

/**
 * The response body stopped delivering data for longer than the stall timeout. This is not proof of being
 * offline (a slow or stuck server looks the same), so callers ask for a connectivity probe instead.
 */
export class StallError extends Error {
  constructor(readonly stallMs: number) {
    super(`No data was received for ${Math.round(stallMs / 1000)} s`)
    this.name = 'StallError'
  }
}

export interface TrackedFetchOptions {
  /** Deadline for the response headers. Once the response arrives it no longer applies (large bodies may take hours). */
  headersTimeoutMs?: number
  /** Aborts the body if no bytes arrive for this long while the reader is waiting for data. */
  stallTimeoutMs?: number
}

export const DEFAULT_HEADERS_TIMEOUT_MS = 15_000
export const DEFAULT_STALL_TIMEOUT_MS = 30_000

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

/** Re-wraps a response so each body read must deliver data within `stallMs`; on a stall the request is aborted. */
function withStallTimeout(res: Response, stallMs: number, abort: (reason: unknown) => void, done: () => void): Response {
  const reader = res.body!.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      let timer: NodeJS.Timeout | undefined
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StallError(stallMs)), stallMs)
      })
      try {
        const r = await Promise.race([reader.read(), stalled])
        if (r.done) {
          done()
          ctrl.close()
          return
        }
        ctrl.enqueue(r.value)
      } catch (err) {
        done()
        if (err instanceof StallError) {
          abort(err)
          void reader.cancel(err).catch(() => undefined)
        }
        ctrl.error(err)
      } finally {
        clearTimeout(timer)
      }
    },
    cancel(reason) {
      done()
      return reader.cancel(reason)
    }
  })
  const wrapped = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  Object.defineProperty(wrapped, 'url', { value: res.url })
  Object.defineProperty(wrapped, 'redirected', { value: res.redirected })
  return wrapped
}

/**
 * Wraps fetch so every request feeds the connectivity state: connection failures throw OfflineError and mark
 * the app offline; any response marks it online.
 *
 * Timeouts: `headersTimeoutMs` covers only the wait for the response headers. The body has no overall deadline;
 * instead a read that gets no bytes for `stallTimeoutMs` fails with StallError (which does not mark the app
 * offline by itself). A plain number is accepted as the headers timeout.
 */
export function trackedFetch(fetchFn: FetchFn, reporter: NetworkReporter, opts: number | TrackedFetchOptions = {}): FetchFn {
  const o: TrackedFetchOptions = typeof opts === 'number' ? { headersTimeoutMs: opts } : opts
  const headersMs = o.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS
  const stallMs = o.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS
  return async (input, init) => {
    const outer = init?.signal ?? null
    const controller = new AbortController()
    const onOuterAbort = () => controller.abort(outer!.reason)
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason)
      else outer.addEventListener('abort', onOuterAbort, { once: true })
    }
    const release = () => outer?.removeEventListener('abort', onOuterAbort)
    let headersTimedOut = false
    const timer = setTimeout(() => {
      headersTimedOut = true
      controller.abort(new DOMException('The server did not answer in time', 'TimeoutError'))
    }, headersMs)
    let res: Response
    try {
      res = await fetchFn(input, { ...init, signal: controller.signal })
    } catch (err) {
      release()
      if (outer?.aborted) throw err
      if (headersTimedOut || isConnectionError(err)) {
        reporter.reportFailure()
        throw new OfflineError(err)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
    reporter.reportSuccess()
    if (!res.body || NULL_BODY_STATUS.has(res.status)) {
      release()
      return res
    }
    return withStallTimeout(res, stallMs, (reason) => controller.abort(reason), release)
  }
}
