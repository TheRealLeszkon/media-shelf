import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ftsQuery, migrate, openDatabase, schemaVersion } from './database'
import { MIGRATIONS } from './migrations'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function tables(db: ReturnType<typeof openDatabase>): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
}

describe('database migrations', () => {
  it('creates the D5 schema on an empty database', () => {
    const db = openDatabase(':memory:')
    expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)!.version)
    const names = tables(db)
    for (const t of ['settings', 'library_items', 'history_entries', 'jobs', 'search_cache', 'thumbnails', 'schema_version', 'startup_metrics', 'library_fts', 'history_fts']) {
      expect(names).toContain(t)
    }
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name)
    expect(indexes).toEqual(expect.arrayContaining(['library_items_created_at', 'history_entries_type_created_at', 'jobs_state']))
  })

  it('is idempotent across repeated runs and reopen (WAL on disk)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ms-db-'))
    dirs.push(dir)
    const file = join(dir, 'test.db')
    const db = openDatabase(file)
    db.prepare("INSERT INTO settings (key, value) VALUES ('a', '1')").run()
    const latest = MIGRATIONS.at(-1)!.version
    expect(migrate(db)).toBe(latest)
    expect(migrate(db)).toBe(latest)
    db.close()
    const again = openDatabase(file)
    expect(schemaVersion(again)).toBe(latest)
    expect({ ...(again.prepare('SELECT COUNT(*) AS n FROM schema_version').get() as object) }).toEqual({ n: MIGRATIONS.length })
    expect({ ...(again.prepare("SELECT value FROM settings WHERE key='a'").get() as object) }).toEqual({ value: '1' })
    expect({ ...(again.prepare('PRAGMA journal_mode').get() as object) }).toEqual({ journal_mode: 'wal' })
    again.close()
  })

  it('applies only newer migrations and rolls back a failing one', () => {
    const db = openDatabase(':memory:')
    const next = MIGRATIONS.at(-1)!.version + 1
    const extra = [...MIGRATIONS, { version: next, sql: 'CREATE TABLE extra (x INTEGER);' }]
    expect(migrate(db, extra)).toBe(next)
    expect(tables(db)).toContain('extra')
    const broken = [...extra, { version: next + 1, sql: 'CREATE TABLE ok3 (x INTEGER); THIS IS NOT SQL;' }]
    expect(() => migrate(db, broken)).toThrow()
    expect(schemaVersion(db)).toBe(next)
    expect(tables(db)).not.toContain('ok3')
  })

  it('keeps FTS in sync through triggers', () => {
    const db = openDatabase(':memory:')
    db.prepare(
      "INSERT INTO library_items (id, path, title, source, format, kind, size, created_at) VALUES ('1', '/a.mp3', 'Lofi Beats', 'youtube', 'mp3', 'audio', 1, 1)"
    ).run()
    const q = 'SELECT id FROM library_items WHERE rowid IN (SELECT rowid FROM library_fts WHERE library_fts MATCH ?)'
    const ids = (text: string) => (db.prepare(q).all(ftsQuery(text)!) as { id: string }[]).map((r) => r.id)
    expect(ids('bea')).toEqual(['1'])
    db.prepare("UPDATE library_items SET title = 'Jazz' WHERE id = '1'").run()
    expect(ids('beats')).toEqual([])
    expect(ids('jazz')).toEqual(['1'])
    db.prepare("DELETE FROM library_items WHERE id = '1'").run()
    expect(ids('jazz')).toEqual([])
  })
})

describe('ftsQuery', () => {
  it('quotes tokens and drops operators', () => {
    expect(ftsQuery('lofi  beats')).toBe('"lofi"* "beats"*')
    expect(ftsQuery('a"b OR c')).toBe('"a"* "b"* "OR"* "c"*')
    expect(ftsQuery(' - ')).toBeNull()
    expect(ftsQuery(undefined)).toBeNull()
  })

  it('migration 2 gives existing thumbnails random ids and keeps Library and History pointing at them', () => {
    const db = openDatabase(':memory:', MIGRATIONS.filter((m) => m.version < 2))
    const old = 'a'.repeat(32)
    db.prepare("INSERT INTO thumbnails (id, url, path, created_at) VALUES (?, 'https://i.ytimg.com/vi/x/mqdefault.jpg', '/t/a.jpg', 1)").run(old)
    db.prepare("INSERT INTO library_items (id, path, title, source, format, kind, size, created_at, thumbnail_id) VALUES ('l1', '/a.mp3', 'A', 'youtube', 'mp3', 'audio', 1, 1, ?)").run(old)
    db.prepare("INSERT INTO history_entries (id, type, payload, search_text, thumbnail_id, created_at) VALUES ('h1', 'play', '{}', 'A', ?, 1)").run(old)
    migrate(db)
    const t = db.prepare('SELECT id, path FROM thumbnails').get() as { id: string; path: string }
    expect(t.id).toMatch(/^[0-9a-f]{32}$/)
    expect(t.id).not.toBe(old)
    expect(t.path).toBe('/t/a.jpg')
    expect((db.prepare("SELECT thumbnail_id AS t FROM library_items WHERE id = 'l1'").get() as { t: string }).t).toBe(t.id)
    expect((db.prepare("SELECT thumbnail_id AS t FROM history_entries WHERE id = 'h1'").get() as { t: string }).t).toBe(t.id)
  })
})
