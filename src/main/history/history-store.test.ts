import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { HistoryPayload } from '@shared/types'
import { openDatabase, transaction } from '../db/database'
import { HistoryStore } from './history-store'

function store(paused = false) {
  let isPaused = paused
  let t = 1_000
  const h = new HistoryStore(openDatabase(':memory:'), () => isPaused, () => (t += 1000))
  return { h, pause: (p: boolean) => (isPaused = p) }
}

const failure: HistoryPayload = {
  type: 'failure',
  title: 'Private clip',
  jobKind: 'download',
  error: { code: 'video_unavailable', message: 'This video isn’t available for download.' },
  retry: { download: { link: { input: 'https://youtu.be/aaaaaaaaaaa', kind: 'youtube_video', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', videoId: 'aaaaaaaaaaa' }, format: 'mp3' } }
}

describe('HistoryStore', () => {
  it('records each kind of action and lists newest first', () => {
    const { h } = store()
    h.record({ type: 'search', query: 'lofi beats' })
    h.record({ type: 'play', media: 'youtube', videoId: 'abc', title: 'Video' })
    h.record({ type: 'download', title: 'Song A', format: 'mp3', libraryItemId: 'l1' }, 'thumb1')
    h.record({ type: 'conversion', title: 'trip', preset: 'mp4_compatible' })
    h.record(failure)
    const page = h.query()
    expect(page.total).toBe(5)
    expect(page.items.map((e) => e.payload.type)).toEqual(['failure', 'conversion', 'download', 'play', 'search'])
    expect(page.items[2]).toMatchObject({ thumbnailId: 'thumb1', payload: { type: 'download', title: 'Song A', format: 'mp3' } })
    expect(page.items[0]!.payload).toEqual(failure) // enough to retry
  })

  it('writes nothing while paused (spec: Pausing history)', () => {
    const { h, pause } = store()
    pause(true)
    expect(h.record({ type: 'search', query: 'secret' })).toBeNull()
    expect(h.query().total).toBe(0)
    pause(false)
    expect(h.record({ type: 'search', query: 'public' })).not.toBeNull()
    expect(h.query().total).toBe(1)
  })

  it('filters to failures and searches text', () => {
    const { h } = store()
    h.record({ type: 'search', query: 'lofi beats' })
    h.record(failure)
    h.record({ type: 'download', title: 'Lofi mix', format: 'mp4' })
    expect(h.query({ type: 'failure' }).items.map((e) => e.payload.type)).toEqual(['failure'])
    expect(h.query({ text: 'lofi' }).total).toBe(2)
    expect(h.query({ text: 'lofi', type: 'search' }).total).toBe(1)
    expect(h.query({ type: 'bogus' as never }).total).toBe(3)
  })

  it('deletes one entry and clears all', async () => {
    const { h } = store()
    const a = h.record({ type: 'search', query: 'a' })!
    h.record({ type: 'search', query: 'b' })
    h.delete(a.id)
    expect(h.query().items.map((e) => (e.payload as { query: string }).query)).toEqual(['b'])
    await h.clearAll()
    expect(h.query()).toEqual({ items: [], total: 0 })
    expect(h.query({ text: 'b' }).total).toBe(0)
  })

  it('clears 10,000 entries in chunks, never blocking the event loop for more than 50 ms in a chunk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ms-hist-'))
    try {
      const db = openDatabase(join(dir, 'h.db'))
      const h = new HistoryStore(db, () => false)
      transaction(db, () => {
        for (let i = 0; i < 10_000; i++) h.record({ type: 'download', title: `Song number ${i} by Artist ${i % 97}`, format: 'mp3' })
      })
      const chunks: number[] = []
      // Something else gets to run between chunks (the main process stays responsive).
      let ticks = 0
      const timer = setInterval(() => ticks++, 0)
      const pending = h.clearAll({ onChunk: (ms) => chunks.push(ms) })
      h.record({ type: 'search', query: 'recorded while clearing' })
      await pending
      clearInterval(timer)
      expect(chunks.length).toBeGreaterThan(1)
      expect(Math.max(...chunks)).toBeLessThan(50)
      expect(ticks).toBeGreaterThan(0)
      expect(h.query().items.map((e) => e.payload.type)).toEqual(['search']) // newer entry kept
      expect(h.query({ text: 'Song' }).total).toBe(0)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('searches 10,000 entries within 50 ms', () => {
    const db = openDatabase(':memory:')
    const h = new HistoryStore(db, () => false)
    const words = ['lofi', 'beats', 'jazz', 'study', 'rain', 'piano', 'night', 'chill']
    transaction(db, () => {
      for (let i = 0; i < 10_000; i++) {
        const title = `${words[i % 8]} ${words[(i * 3) % 8]} ${i}`
        if (i % 4 === 0) h.record({ type: 'search', query: title })
        else if (i % 4 === 1) h.record({ type: 'download', title, format: 'mp3' })
        else if (i % 4 === 2) h.record({ type: 'play', media: 'youtube', videoId: 'x', title })
        else h.record({ ...failure, title })
      }
    })
    h.query({ text: 'warm' })
    for (const q of [{ text: 'lofi' }, { text: 'jazz pia', type: 'failure' as const }, { type: 'download' as const }, { text: 'nomatch' }, {}]) {
      const t = performance.now()
      const r = h.query({ ...q, limit: 100 })
      const ms = performance.now() - t
      expect(ms, JSON.stringify(q)).toBeLessThan(50)
      expect(r.items.length).toBeLessThanOrEqual(100)
    }
  })
})
