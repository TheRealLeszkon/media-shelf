import type { Result, SearchErrorCode, SearchResponse, SearchResult } from '@shared/types'
import type { Db } from '../db/database'
import { appError } from '../errors'
import { OfflineError, type FetchFn } from '../net/errors'

// YouTube search (task 5.1, design D9): search.list (100 units) + videos.list (1 unit) for durations,
// typed error mapping and a 24 h cache keyed by normalized query. Only Search and key validation call the API.

export const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3'
export const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_RESULTS = 25

export type ApiErrorCode = Exclude<SearchErrorCode, 'no_api_key'>

interface ApiErrorBody {
  error?: { code?: number; message?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> }
}

/** Maps a YouTube Data API error response to a typed error code. */
export function mapApiError(status: number, body: unknown): ApiErrorCode {
  const err = (body as ApiErrorBody | null)?.error
  const reasons = [...(err?.errors ?? []).map((e) => e.reason), ...(err?.details ?? []).map((d) => d.reason)].filter(Boolean) as string[]
  const has = (...r: string[]) => reasons.some((x) => r.includes(x))
  if (has('quotaExceeded', 'dailyLimitExceeded', 'RATE_LIMIT_EXCEEDED')) return 'quota_exceeded'
  if (
    has('keyInvalid', 'API_KEY_INVALID', 'keyExpired', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
      'accessNotConfigured', 'SERVICE_DISABLED', 'ipRefererBlocked', 'forbidden')
  )
    return 'invalid_api_key'
  if (status === 400 && /api key/i.test(err?.message ?? '')) return 'invalid_api_key'
  return 'unknown'
}

/** Parses ISO-8601 durations like PT1H2M3S. Returns null for live streams (P0D) or unparseable values. */
export function parseIsoDuration(iso: string | undefined): number | null {
  if (!iso) return null
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso)
  if (!m) return null
  const [, d, h, min, s] = m.map((x) => Number(x ?? 0))
  const total = (d ?? 0) * 86400 + (h ?? 0) * 3600 + (min ?? 0) * 60 + (s ?? 0)
  return total > 0 ? total : null
}

export function normalizeQuery(q: string): string {
  return q.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' }
function decodeEntities(s: string): string {
  return s.replace(/&(amp|quot|#39|lt|gt);/g, (m) => ENTITIES[m] ?? m)
}

class ApiFailure extends Error {
  constructor(public readonly code: ApiErrorCode) {
    super(code)
  }
}

export class YouTubeClient {
  constructor(
    private readonly fetchFn: FetchFn,
    private readonly apiBase = YOUTUBE_API
  ) {}

  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = `${this.apiBase}/${path}?${new URLSearchParams(params).toString()}`
    let res: Response
    try {
      res = await this.fetchFn(url, { headers: { Accept: 'application/json' } })
    } catch (err) {
      if (err instanceof OfflineError) throw new ApiFailure('offline')
      throw new ApiFailure('unknown')
    }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    if (!res.ok) throw new ApiFailure(mapApiError(res.status, body))
    return body
  }

  async search(query: string, key: string): Promise<SearchResult[]> {
    const search = (await this.get('search', {
      part: 'snippet',
      type: 'video',
      maxResults: String(MAX_RESULTS),
      q: query,
      key
    })) as { items?: Array<{ id?: { videoId?: string }; snippet?: Record<string, unknown> }> }
    const items = (search.items ?? []).filter((i) => i.id?.videoId)
    if (items.length === 0) return []
    const ids = items.map((i) => i.id!.videoId!)
    const videos = (await this.get('videos', { part: 'contentDetails', id: ids.join(','), key })) as {
      items?: Array<{ id: string; contentDetails?: { duration?: string } }>
    }
    const durations = new Map((videos.items ?? []).map((v) => [v.id, parseIsoDuration(v.contentDetails?.duration)]))
    return items.map((i) => {
      const s = (i.snippet ?? {}) as {
        title?: string
        channelTitle?: string
        publishedAt?: string
        thumbnails?: Record<string, { url?: string }>
      }
      const id = i.id!.videoId!
      const thumb = s.thumbnails?.['medium']?.url ?? s.thumbnails?.['high']?.url ?? s.thumbnails?.['default']?.url ?? `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
      return {
        videoId: id,
        title: decodeEntities(s.title ?? ''),
        channelTitle: decodeEntities(s.channelTitle ?? ''),
        durationSec: durations.get(id) ?? null,
        thumbnailUrl: thumb,
        publishedAt: s.publishedAt ?? ''
      }
    })
  }

  /**
   * Validates a key with a 1-unit videos.list call. Quota errors mean the key itself is accepted.
   * Returns 'offline' when the network is unreachable, so the caller can defer the check.
   */
  async validateKey(key: string): Promise<'valid' | 'invalid' | 'offline' | 'unknown'> {
    try {
      await this.get('videos', { part: 'id', id: 'jNQXAC9IVRw', key })
      return 'valid'
    } catch (err) {
      const code = err instanceof ApiFailure ? err.code : 'unknown'
      if (code === 'quota_exceeded') return 'valid'
      if (code === 'invalid_api_key') return 'invalid'
      if (code === 'offline') return 'offline'
      return 'unknown'
    }
  }
}

export interface SearchServiceDeps {
  db: Db
  client: YouTubeClient
  getApiKey: () => string | null
  /** Current key status; 'invalid' short-circuits without spending quota. */
  getKeyStatus: () => string
  onKeyStatus: (status: 'valid' | 'invalid') => void
  /** Resolves the current connectivity, probing if offline. */
  ensureOnline: () => Promise<boolean>
  now?: () => number
  ttlMs?: number
}

export class SearchService {
  constructor(private readonly deps: SearchServiceDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private cached(query: string): SearchResult[] | null {
    const row = this.deps.db.prepare('SELECT results, fetched_at FROM search_cache WHERE query = ?').get(query) as
      | { results: string; fetched_at: number }
      | undefined
    if (!row) return null
    if (this.now() - row.fetched_at > (this.deps.ttlMs ?? SEARCH_CACHE_TTL_MS)) return null
    return JSON.parse(row.results) as SearchResult[]
  }

  async search(rawQuery: string): Promise<Result<SearchResponse, SearchErrorCode>> {
    const query = String(rawQuery ?? '').trim().slice(0, 500)
    const key = this.deps.getApiKey()
    if (!key) return { ok: false, error: appError('no_api_key') }
    if (this.deps.getKeyStatus() === 'invalid') return { ok: false, error: appError('invalid_api_key') }
    const norm = normalizeQuery(query)
    if (!norm) return { ok: true, value: { query, results: [], fromCache: false } }

    const hit = this.cached(norm)
    if (hit) return { ok: true, value: { query, results: hit, fromCache: true } }

    if (!(await this.deps.ensureOnline())) return { ok: false, error: appError('offline') }
    try {
      const results = await this.deps.client.search(query, key)
      this.deps.onKeyStatus('valid')
      this.deps.db
        .prepare(
          'INSERT INTO search_cache (query, results, fetched_at) VALUES (?, ?, ?) ON CONFLICT(query) DO UPDATE SET results = excluded.results, fetched_at = excluded.fetched_at'
        )
        .run(norm, JSON.stringify(results), this.now())
      this.prune()
      return { ok: true, value: { query, results, fromCache: false } }
    } catch (err) {
      const code: ApiErrorCode = err instanceof ApiFailure ? err.code : 'unknown'
      if (code === 'invalid_api_key') this.deps.onKeyStatus('invalid')
      return { ok: false, error: appError(code) }
    }
  }

  private prune(): void {
    this.deps.db.prepare('DELETE FROM search_cache WHERE fetched_at < ?').run(this.now() - (this.deps.ttlMs ?? SEARCH_CACHE_TTL_MS))
  }
}
