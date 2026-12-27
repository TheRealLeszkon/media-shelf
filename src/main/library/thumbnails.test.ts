import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../db/database'
import { ThumbnailCache, youtubeThumbnailUrl } from './thumbnails'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-thumbs-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('ThumbnailCache', () => {
  it('downloads once, stores the file and reuses the ID', async () => {
    const fetchFn = vi.fn(async () => new Response(Buffer.from('JPEGDATA'), { headers: { 'content-type': 'image/jpeg' } }))
    const db = openDatabase(':memory:')
    const cache = new ThumbnailCache(db, dir, fetchFn)
    const url = youtubeThumbnailUrl('abcdefghijk')
    const [a, b] = await Promise.all([cache.cache(url), cache.cache(url)])
    expect(a).toBeTruthy()
    expect(b).toBe(a)
    expect(await cache.cache(url)).toBe(a)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const path = cache.pathById(a!)!
    expect(path.endsWith('.jpg')).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('JPEGDATA')
  })

  it('uses random ids, not ones derived from the URL', async () => {
    const fetchFn = async () => new Response(Buffer.from('JPEGDATA'), { headers: { 'content-type': 'image/jpeg' } })
    const url = youtubeThumbnailUrl('abcdefghijk')
    const a = await new ThumbnailCache(openDatabase(':memory:'), join(dir, 'a'), fetchFn).cache(url)
    const b = await new ThumbnailCache(openDatabase(':memory:'), join(dir, 'b'), fetchFn).cache(url)
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(b).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b) // same URL, different install: unguessable
    expect(a).not.toBe(createHash('sha256').update(url).digest('hex').slice(0, 32))
  })

  it('never throws and refuses non-allowlisted hosts', async () => {
    const failing = new ThumbnailCache(openDatabase(':memory:'), dir, async () => Promise.reject(new Error('offline')))
    expect(await failing.cache(youtubeThumbnailUrl('x'))).toBeNull()
    const notFound = new ThumbnailCache(openDatabase(':memory:'), dir, async () => new Response('', { status: 404 }))
    expect(await notFound.cache(youtubeThumbnailUrl('x'))).toBeNull()
    const spy = vi.fn()
    const strict = new ThumbnailCache(openDatabase(':memory:'), dir, spy)
    expect(await strict.cache('https://evil.example/x.jpg')).toBeNull()
    expect(await strict.cache('http://i.ytimg.com/vi/x/mqdefault.jpg')).toBeNull()
    expect(await strict.cache(undefined)).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('prunes unreferenced thumbnails', async () => {
    const db = openDatabase(':memory:')
    const cache = new ThumbnailCache(db, dir, async () => new Response('x', { headers: { 'content-type': 'image/png' } }))
    const id = (await cache.cache(youtubeThumbnailUrl('a')))!
    const kept = (await cache.cache(youtubeThumbnailUrl('b')))!
    db.prepare("INSERT INTO library_items (id, path, title, source, format, kind, size, thumbnail_id, created_at) VALUES ('l', '/x', 't', 'youtube', 'mp3', 'audio', 1, ?, 1)").run(kept)
    const path = cache.pathById(id)!
    expect(await cache.prune()).toBe(1)
    expect(existsSync(path)).toBe(false)
    expect(cache.pathById(kept)).not.toBeNull()
  })
})
