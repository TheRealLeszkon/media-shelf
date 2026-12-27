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
 * Wraps fetch so every request feeds the connectivity state: connection failures throw OfflineError and mark
 * the app offline; any response marks it online.
 */
export function trackedFetch(fetchFn: FetchFn, reporter: NetworkReporter, timeoutMs = 15_000): FetchFn {
  return async (input, init) => {
    try {
      const signal = init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
      const res = await fetchFn(input, { ...init, signal })
      reporter.reportSuccess()
      return res
    } catch (err) {
      if (init?.signal?.aborted) throw err
      if (isConnectionError(err)) {
        reporter.reportFailure()
        throw new OfflineError(err)
      }
      throw err
    }
  }
}
