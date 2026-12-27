import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../db/database'
import { OfflineError, type FetchFn } from '../net/errors'
import { mapApiError, normalizeQuery, parseIsoDuration, SearchService, YouTubeClient } from './search-client'

const fx = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf8'))
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Replays recorded API responses by endpoint. */
function recorded(routes: { search?: () => Response; videos?: () => Response }): FetchFn & { calls: string[] } {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    if (url.includes('/search?')) return routes.search!()
    if (url.includes('/videos?')) return routes.videos!()
    throw new Error(`unexpected ${url}`)
  }) as FetchFn & { calls: string[] }
  f.calls = calls
  return f
}

function service(fetchFn: FetchFn, opts: { key?: string | null; status?: string; online?: boolean; now?: () => number } = {}) {
  const statusChanges: string[] = []
  const svc = new SearchService({
    db: openDatabase(':memory:'),
    client: new YouTubeClient(fetchFn),
    getApiKey: () => (opts.key === undefined ? 'AIzaKey' : opts.key),
    getKeyStatus: () => opts.status ?? 'valid',
    onKeyStatus: (s) => statusChanges.push(s),
    ensureOnline: async () => opts.online ?? true,
    now: opts.now
  })
  return { svc, statusChanges }
}

const ok = () => recorded({ search: () => json(fx('search-list.json')), videos: () => json(fx('videos-list.json')) })

describe('SearchService', () => {
  it('returns results with title, channel, thumbnail and duration from search.list + videos.list', async () => {
    const f = ok()
    const { svc, statusChanges } = service(f)
    const r = await svc.search('lofi beats')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.fromCache).toBe(false)
    expect(r.value.results).toHaveLength(3)
    expect(r.value.results[0]).toEqual({
      videoId: 'jfKfPfyJRdk',
      title: 'lofi hip hop radio 📚 beats to relax/study to',
      channelTitle: 'Lofi Girl',
      durationSec: null, // live stream
      thumbnailUrl: 'https://i.ytimg.com/vi/jfKfPfyJRdk/mqdefault_live.jpg',
      publishedAt: '2022-07-12T12:12:29Z'
    })
    expect(r.value.results[1]!.durationSec).toBe(3723)
    expect(r.value.results[2]).toMatchObject({ title: 'Rock & Roll "Lofi" Beats', channelTitle: 'Chill & Co', durationSec: 253 })
    expect(f.calls[0]).toContain('type=video')
    expect(f.calls[1]).toContain('id=jfKfPfyJRdk%2ClTRiuFIWV54%2C5qap5aO4i9A')
    expect(statusChanges).toEqual(['valid'])
  })

  it('serves a repeated query from the cache without a new API call (spec: Repeated query)', async () => {
    const f = ok()
    let now = 1_000_000
    const { svc } = service(f, { now: () => now })
    await svc.search('lofi beats')
    await svc.search('jazz')
    expect(f.calls).toHaveLength(4)
    now += 60 * 60 * 1000
    const again = await svc.search('  LOFI   beats ')
    expect(again.ok && again.value.fromCache).toBe(true)
    expect(f.calls).toHaveLength(4)
    // Expired after 24 h.
    now += 24 * 60 * 60 * 1000
    const expired = await svc.search('lofi beats')
    expect(expired.ok && expired.value.fromCache).toBe(false)
    expect(f.calls).toHaveLength(6)
  })

  it('returns an empty list for no results without calling videos.list', async () => {
    const f = recorded({ search: () => json(fx('search-empty.json')) })
    const r = await service(f).svc.search('qwxzzv')
    expect(r).toEqual({ ok: true, value: { query: 'qwxzzv', results: [], fromCache: false } })
    expect(f.calls).toHaveLength(1)
  })

  it('maps quota exceeded', async () => {
    const r = await service(recorded({ search: () => json(fx('error-quota.json'), 403) })).svc.search('x')
    expect(r.ok === false && r.error.code).toBe('quota_exceeded')
    expect(r.ok === false && r.error.message).toMatch(/midnight Pacific/)
  })

  it('maps an invalid key and marks the key invalid', async () => {
    const { svc, statusChanges } = service(recorded({ search: () => json(fx('error-key-invalid.json'), 400) }))
    const r = await svc.search('x')
    expect(r.ok === false && r.error.code).toBe('invalid_api_key')
    expect(statusChanges).toEqual(['invalid'])
  })

  it('maps a key whose project has the API disabled to invalid key', async () => {
    const r = await service(recorded({ search: () => json(fx('error-api-disabled.json'), 403) })).svc.search('x')
    expect(r.ok === false && r.error.code).toBe('invalid_api_key')
  })

  it('reports no key without any network call', async () => {
    const f = ok()
    const r = await service(f, { key: null }).svc.search('x')
    expect(r.ok === false && r.error.code).toBe('no_api_key')
    expect(f.calls).toHaveLength(0)
  })

  it('reports offline when the connection is down, distinct from other errors', async () => {
    const f = ok()
    const r = await service(f, { online: false }).svc.search('x')
    expect(r.ok === false && r.error.code).toBe('offline')
    expect(f.calls).toHaveLength(0)
    const dropped: FetchFn = async () => {
      throw new OfflineError()
    }
    const r2 = await service(dropped).svc.search('x')
    expect(r2.ok === false && r2.error.code).toBe('offline')
  })

  it('maps server errors to unknown', async () => {
    const r = await service(recorded({ search: () => json(fx('error-backend.json'), 503) })).svc.search('x')
    expect(r.ok === false && r.error.code).toBe('unknown')
  })
})

describe('YouTubeClient.validateKey', () => {
  it('maps responses to key states', async () => {
    const v = (res: () => Response) => new YouTubeClient(recorded({ videos: res })).validateKey('k')
    expect(await v(() => json(fx('videos-list.json')))).toBe('valid')
    expect(await v(() => json(fx('error-key-invalid.json'), 400))).toBe('invalid')
    expect(await v(() => json(fx('error-quota.json'), 403))).toBe('valid')
    expect(await v(() => json(fx('error-backend.json'), 503))).toBe('unknown')
    const offline = new YouTubeClient(vi.fn(async () => Promise.reject(new OfflineError())))
    expect(await offline.validateKey('k')).toBe('offline')
  })
})

describe('helpers', () => {
  it('parses ISO durations', () => {
    expect(parseIsoDuration('PT4M13S')).toBe(253)
    expect(parseIsoDuration('PT1H')).toBe(3600)
    expect(parseIsoDuration('P1DT1S')).toBe(86401)
    expect(parseIsoDuration('P0D')).toBeNull()
    expect(parseIsoDuration('garbage')).toBeNull()
  })
  it('normalizes queries', () => {
    expect(normalizeQuery('  Lofi   BEATS ')).toBe('lofi beats')
  })
  it('maps unknown error bodies', () => {
    expect(mapApiError(500, null)).toBe('unknown')
    expect(mapApiError(400, { error: { message: 'API key expired. Please renew the API key.' } })).toBe('invalid_api_key')
  })
})
