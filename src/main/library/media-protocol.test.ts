import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mediaUrl } from '@shared/types'
import { handleMediaRequest, isAllowedMediaInitiator, parseRange, type MediaLookup } from './media-protocol'

let dir: string
let lookup: MediaLookup
const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-media-'))
  writeFileSync(join(dir, 'song.mp3'), bytes)
  writeFileSync(join(dir, 'thumb.jpg'), 'jpg')
  writeFileSync(join(dir, 'secret.txt'), 'secret')
  const items: Record<string, string> = { 'item-1': join(dir, 'song.mp3'), 'gone': join(dir, 'moved.mp3') }
  const thumbs: Record<string, string> = { 't 1': join(dir, 'thumb.jpg') }
  lookup = { item: (id) => items[id] ?? null, thumb: (id) => thumbs[id] ?? null }
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const get = (url: string, headers: Record<string, string> = {}, method = 'GET') => handleMediaRequest(new Request(url, { headers, method }), lookup)

describe('media:// protocol', () => {
  it('serves a Library item by ID with its content type', async () => {
    const res = await get(mediaUrl('item', 'item-1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes)
  })

  it('serves byte ranges for seeking', async () => {
    const res = await get(mediaUrl('item', 'item-1'), { Range: 'bytes=100-199' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 100-199/1000')
    expect(res.headers.get('content-length')).toBe('100')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes.subarray(100, 200))
    const open = await get(mediaUrl('item', 'item-1'), { Range: 'bytes=990-' })
    expect(Buffer.from(await open.arrayBuffer())).toEqual(bytes.subarray(990))
    const suffix = await get(mediaUrl('item', 'item-1'), { Range: 'bytes=-10' })
    expect(suffix.headers.get('content-range')).toBe('bytes 990-999/1000')
  })

  it('rejects unsatisfiable ranges with 416', async () => {
    const res = await get(mediaUrl('item', 'item-1'), { Range: 'bytes=5000-' })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */1000')
  })

  it('serves cached thumbnails by encoded ID', async () => {
    const res = await get(mediaUrl('thumb', 't 1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
  })

  it('refuses unknown IDs, missing files, raw paths and other hosts', async () => {
    expect((await get(mediaUrl('item', 'nope'))).status).toBe(404)
    expect((await get(mediaUrl('item', 'gone'))).status).toBe(404)
    expect((await get(mediaUrl('thumb', 'item-1'))).status).toBe(404)
    expect((await get(`media://item/${encodeURIComponent(join(dir, 'secret.txt'))}`)).status).toBe(404)
    expect((await get('media://item/../secret.txt')).status).toBe(404)
    expect((await get('media://item/a/b')).status).toBe(404)
    expect((await get('media://file/item-1')).status).toBe(404)
    expect((await get(mediaUrl('item', 'item-1'), {}, 'POST')).status).toBe(405)
  })

  it('answers HEAD without a body', async () => {
    const res = await get(mediaUrl('item', 'item-1'), {}, 'HEAD')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('1000')
  })
})

describe('media:// initiator check', () => {
  const APP = 'http://127.0.0.1:47831'

  it('allows the app origin top frame', () => {
    expect(isAllowedMediaInitiator({ frameUrl: `${APP}/`, isTopFrame: true, referrer: `${APP}/` }, [APP])).toBe(true)
    expect(isAllowedMediaInitiator({ frameUrl: null, referrer: `${APP}/` }, [APP])).toBe(true) // frame already gone
    expect(isAllowedMediaInitiator({ frameUrl: null, referrer: '', fromMainProcess: true }, [APP])).toBe(true) // main's own net.fetch
  })

  it('refuses the YouTube iframe, other origins, subframes and unknown initiators', () => {
    const cases = [
      { frameUrl: 'https://www.youtube.com/embed/abc', isTopFrame: false, referrer: 'https://www.youtube.com/' },
      { frameUrl: `${APP}/`, isTopFrame: false, referrer: `${APP}/` },
      { frameUrl: 'https://evil.test/', isTopFrame: true, referrer: `${APP}/` },
      { frameUrl: 'http://127.0.0.1:9999/', isTopFrame: true },
      { frameUrl: null, referrer: 'https://www.youtube.com/' },
      { frameUrl: null, referrer: '' },
      { frameUrl: null, referrer: 'https://www.youtube.com/sw.js', fromMainProcess: true },
      {}
    ]
    for (const c of cases) expect(isAllowedMediaInitiator(c, [APP])).toBe(false)
  })
})

describe('parseRange', () => {
  it.each([
    [null, null],
    ['bytes=0-0', { start: 0, end: 0 }],
    ['bytes=0-99999', { start: 0, end: 999 }],
    ['bytes=-0', 'invalid'],
    ['bytes=-', 'invalid'],
    ['items=0-1', 'invalid'],
    ['bytes=10-5', 'invalid'],
    ['bytes=0-1,5-6', null]
  ])('%j', (h, expected) => {
    expect(parseRange(h, 1000)).toEqual(expected)
  })
})
