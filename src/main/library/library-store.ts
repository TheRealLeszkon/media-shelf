import { randomUUID } from 'node:crypto'
import type { JobSource, LibraryItem, LibraryQuery, LibrarySort, MediaKind, Page } from '@shared/types'
import { ftsQuery, type Db } from '../db/database'

// Library = files the app created (media-library spec). Queries are indexed and paged (design D5).

interface Row {
  id: string
  path: string
  title: string
  source: string
  source_id: string | null
  format: string
  kind: string
  size: number
  thumbnail_id: string | null
  created_at: number
  missing: number
}

const SORTS: Record<LibrarySort, string> = {
  date_desc: 'li.created_at DESC, li.rowid DESC',
  date_asc: 'li.created_at ASC, li.rowid ASC',
  title_asc: 'li.title COLLATE NOCASE ASC, li.rowid ASC',
  size_desc: 'li.size DESC, li.rowid DESC'
}

export const MAX_PAGE = 500

function toItem(r: Row): LibraryItem {
  return {
    id: r.id,
    title: r.title,
    path: r.path,
    source: r.source as JobSource,
    format: r.format,
    kind: r.kind as MediaKind,
    sizeBytes: r.size,
    createdAt: r.created_at,
    missing: r.missing === 1,
    thumbnailId: r.thumbnail_id,
    sourceId: r.source_id
  }
}

export interface NewLibraryItem {
  title: string
  path: string
  source: JobSource
  format: string
  kind: MediaKind
  sizeBytes: number
  thumbnailId?: string | null
  sourceId?: string | null
  createdAt?: number
}

export class LibraryStore {
  constructor(private readonly db: Db) {}

  add(item: NewLibraryItem): LibraryItem {
    const id = randomUUID()
    this.db
      .prepare(
        'INSERT INTO library_items (id, path, title, source, source_id, format, kind, size, thumbnail_id, created_at, missing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)'
      )
      .run(id, item.path, item.title, item.source, item.sourceId ?? null, item.format, item.kind, item.sizeBytes, item.thumbnailId ?? null, item.createdAt ?? Date.now())
    return this.get(id)!
  }

  get(id: string): LibraryItem | null {
    const row = this.db.prepare('SELECT * FROM library_items WHERE id = ?').get(String(id)) as Row | undefined
    return row ? toItem(row) : null
  }

  query(q: LibraryQuery = {}): Page<LibraryItem> {
    const where: string[] = []
    const params: (string | number)[] = []
    const match = ftsQuery(typeof q.text === 'string' ? q.text : undefined)
    if (match) {
      where.push('li.rowid IN (SELECT rowid FROM library_fts WHERE library_fts MATCH ?)')
      params.push(match)
    }
    if (q.kind === 'audio' || q.kind === 'video') {
      where.push('li.kind = ?')
      params.push(q.kind)
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const order = SORTS[q.sort as LibrarySort] ?? SORTS.date_desc
    const limit = Math.min(Math.max(1, Math.floor(Number(q.limit) || 100)), MAX_PAGE)
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0))
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM library_items li ${whereSql}`).get(...params) as { n: number }).n
    const rows = this.db
      .prepare(`SELECT li.* FROM library_items li ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Row[]
    return { items: rows.map(toItem), total }
  }

  remove(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM library_items WHERE id = ?').run(String(id)).changes) > 0
  }

  setMissing(id: string, missing: boolean): void {
    this.db.prepare('UPDATE library_items SET missing = ? WHERE id = ?').run(missing ? 1 : 0, id)
  }

  relocate(id: string, path: string, sizeBytes: number): LibraryItem | null {
    this.db.prepare('UPDATE library_items SET path = ?, size = ?, missing = 0 WHERE id = ?').run(path, sizeBytes, id)
    return this.get(id)
  }

  setThumbnail(id: string, thumbnailId: string): void {
    this.db.prepare('UPDATE library_items SET thumbnail_id = ? WHERE id = ?').run(thumbnailId, id)
  }

  pathsFor(ids: string[]): Array<{ id: string; path: string; missing: boolean }> {
    const list = ids.slice(0, MAX_PAGE).map(String)
    if (list.length === 0) return []
    const rows = this.db
      .prepare(`SELECT id, path, missing FROM library_items WHERE id IN (${list.map(() => '?').join(',')})`)
      .all(...list) as Array<{ id: string; path: string; missing: number }>
    return rows.map((r) => ({ id: r.id, path: r.path, missing: r.missing === 1 }))
  }

  /** Path for the media:// protocol (lookup by ID only, design D4). */
  pathById(id: string): string | null {
    const row = this.db.prepare('SELECT path FROM library_items WHERE id = ?').get(id) as { path: string } | undefined
    return row?.path ?? null
  }
}
