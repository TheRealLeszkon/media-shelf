import { randomUUID } from 'node:crypto'
import type { HistoryEntry, HistoryPayload, HistoryQuery, HistoryType, Page } from '@shared/types'
import { ftsQuery, type Db } from '../db/database'

// History = what the user did (activity-history spec). Local only, kept until deleted or cleared.

const TYPES: readonly HistoryType[] = ['search', 'play', 'download', 'conversion', 'failure']
export const MAX_PAGE = 500

interface Row {
  id: string
  payload: string
  thumbnail_id: string | null
  created_at: number
}

function searchText(p: HistoryPayload): string {
  switch (p.type) {
    case 'search':
      return p.query
    case 'play':
    case 'download':
    case 'conversion':
    case 'failure':
      return p.title
  }
}

export class HistoryStore {
  constructor(
    private readonly db: Db,
    /** Recording is skipped while history is paused (settings.historyPaused). */
    private readonly isPaused: () => boolean,
    private readonly now: () => number = Date.now
  ) {}

  /** Records an entry unless history is paused. Returns the entry, or null when nothing was written. */
  record(payload: HistoryPayload, thumbnailId: string | null = null): HistoryEntry | null {
    if (this.isPaused()) return null
    const entry: HistoryEntry = { id: randomUUID(), createdAt: this.now(), thumbnailId, payload }
    this.db
      .prepare('INSERT INTO history_entries (id, type, payload, search_text, thumbnail_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(entry.id, payload.type, JSON.stringify(payload), searchText(payload), thumbnailId, entry.createdAt)
    return entry
  }

  setThumbnail(id: string, thumbnailId: string): void {
    this.db.prepare('UPDATE history_entries SET thumbnail_id = ? WHERE id = ?').run(thumbnailId, id)
  }

  query(q: HistoryQuery = {}): Page<HistoryEntry> {
    const where: string[] = []
    const params: (string | number)[] = []
    const match = ftsQuery(typeof q.text === 'string' ? q.text : undefined)
    if (match) {
      where.push('h.rowid IN (SELECT rowid FROM history_fts WHERE history_fts MATCH ?)')
      params.push(match)
    }
    if (q.type && q.type !== 'all' && TYPES.includes(q.type)) {
      where.push('h.type = ?')
      params.push(q.type)
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const limit = Math.min(Math.max(1, Math.floor(Number(q.limit) || 100)), MAX_PAGE)
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0))
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM history_entries h ${whereSql}`).get(...params) as { n: number }).n
    const rows = this.db
      .prepare(`SELECT h.id, h.payload, h.thumbnail_id, h.created_at FROM history_entries h ${whereSql} ORDER BY h.created_at DESC, h.rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Row[]
    return {
      items: rows.map((r) => ({ id: r.id, createdAt: r.created_at, thumbnailId: r.thumbnail_id, payload: JSON.parse(r.payload) as HistoryPayload })),
      total
    }
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM history_entries WHERE id = ?').run(String(id))
  }

  /** Removes every entry. Library items and files are untouched (separate table, no cascade). */
  clearAll(): void {
    this.db.exec('DELETE FROM history_entries')
    this.db.exec("INSERT INTO history_fts(history_fts) VALUES ('optimize')")
  }
}
