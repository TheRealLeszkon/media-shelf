import { describe, expect, it } from 'vitest'
import { openDatabase, transaction } from '../db/database'
import { HistoryStore } from '../history/history-store'
import { LibraryStore } from './library-store'

const WORDS = ['lofi', 'beats', 'jazz', 'study', 'rain', 'piano', 'night', 'chill', 'summer', 'live', 'session', 'mix', 'guitar', 'ambient', 'focus']

function seed(n: number) {
  const db = openDatabase(':memory:')
  const lib = new LibraryStore(db)
  transaction(db, () => {
    for (let i = 0; i < n; i++) {
      const title = `${WORDS[i % 15]} ${WORDS[(i * 7) % 15]} ${WORDS[(i * 11) % 15]} track ${i}`
      lib.add({ title, path: `/m/${i}.mp3`, source: i % 3 === 0 ? 'local' : 'youtube', format: i % 2 ? 'mp3' : 'mp4', kind: i % 2 ? 'audio' : 'video', sizeBytes: (i * 7919) % 100000, createdAt: 1_700_000_000_000 + i * 1000 })
    }
  })
  return { db, lib }
}

function timeMs(fn: () => void): number {
  const t = performance.now()
  fn()
  return performance.now() - t
}

describe('LibraryStore', () => {
  it('filters by kind and text (spec: Filtering audio)', () => {
    const db = openDatabase(':memory:')
    const lib = new LibraryStore(db)
    lib.add({ title: 'Chill beats', path: '/a.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 1 })
    lib.add({ title: 'Beats video', path: '/b.mp4', source: 'youtube', format: 'mp4', kind: 'video', sizeBytes: 2 })
    lib.add({ title: 'Jazz', path: '/c.mp3', source: 'local', format: 'mp3', kind: 'audio', sizeBytes: 3 })
    const r = lib.query({ text: 'beats', kind: 'audio' })
    expect(r.total).toBe(1)
    expect(r.items.map((i) => i.title)).toEqual(['Chill beats'])
    expect(lib.query({ kind: 'all' }).total).toBe(3)
  })

  it('sorts by date, title and size', () => {
    const lib = new LibraryStore(openDatabase(':memory:'))
    lib.add({ title: 'b', path: '/1', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 5, createdAt: 2 })
    lib.add({ title: 'A', path: '/2', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 9, createdAt: 1 })
    lib.add({ title: 'c', path: '/3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 1, createdAt: 3 })
    const titles = (sort: never) => lib.query({ sort }).items.map((i) => i.title)
    expect(titles('date_desc' as never)).toEqual(['c', 'b', 'A'])
    expect(titles('date_asc' as never)).toEqual(['A', 'b', 'c'])
    expect(titles('title_asc' as never)).toEqual(['A', 'b', 'c'])
    expect(titles('size_desc' as never)).toEqual(['A', 'b', 'c'])
    expect(titles('bogus' as never)).toEqual(['c', 'b', 'A'])
  })

  it('pages results and clamps page sizes', () => {
    const { lib } = seed(1200)
    const p = lib.query({ offset: 100, limit: 50 })
    expect(p.total).toBe(1200)
    expect(p.items).toHaveLength(50)
    expect(lib.query({ limit: 100000 }).items).toHaveLength(500)
  })

  it('relocates, marks missing and removes entries', () => {
    const lib = new LibraryStore(openDatabase(':memory:'))
    const item = lib.add({ title: 't', path: '/old.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 1 })
    lib.setMissing(item.id, true)
    expect(lib.get(item.id)!.missing).toBe(true)
    expect(lib.relocate(item.id, '/new.mp3', 2)).toMatchObject({ path: '/new.mp3', sizeBytes: 2, missing: false })
    expect(lib.pathById(item.id)).toBe('/new.mp3')
    expect(lib.remove(item.id)).toBe(true)
    expect(lib.pathById(item.id)).toBeNull()
  })

  it('searches 10,000 items within 50 ms (spec: Find files)', () => {
    const { lib } = seed(10_000)
    lib.query({ text: 'warm' }) // warm statement cache
    const cases = [
      { text: 'beats' },
      { text: 'lofi jaz', kind: 'audio' as const },
      { text: 'track 99', sort: 'title_asc' as const },
      { kind: 'video' as const, sort: 'size_desc' as const },
      { text: 'zzz-no-match' }
    ]
    for (const q of cases) {
      const ms = Math.max(...[0, 1, 2].map(() => timeMs(() => lib.query({ ...q, limit: 100 }))))
      expect(ms, JSON.stringify(q)).toBeLessThan(50)
    }
    expect(lib.query({ text: 'beats' }).total).toBeGreaterThan(1000)
  })

  it('is independent of History (spec: Clearing history)', async () => {
    const db = openDatabase(':memory:')
    const lib = new LibraryStore(db)
    const history = new HistoryStore(db, () => false)
    const item = lib.add({ title: 'Song A', path: '/a.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 1 })
    history.record({ type: 'download', title: 'Song A', format: 'mp3', libraryItemId: item.id })
    await history.clearAll()
    expect(history.query().total).toBe(0)
    expect(lib.get(item.id)).not.toBeNull()
    history.record({ type: 'download', title: 'Song A', format: 'mp3', libraryItemId: item.id })
    lib.remove(item.id)
    expect(history.query().total).toBe(1)
  })
})
