import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db } from '../db/database'
import type { FetchFn } from '../net/errors'

// Thumbnails are downloaded once into app data and served through media:// so History and Library
// render offline (design D5, task 8.9).

const EXT_BY_TYPE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }
const MAX_BYTES = 5 * 1024 * 1024

export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`
}

export function archiveThumbnailUrl(archiveId: string): string {
  return `https://archive.org/services/img/${encodeURIComponent(archiveId)}`
}

const ALLOWED_HOSTS = new Set(['i.ytimg.com', 'i1.ytimg.com', 'i2.ytimg.com', 'i3.ytimg.com', 'i4.ytimg.com', 'i9.ytimg.com', 'img.youtube.com', 'archive.org'])

export class ThumbnailCache {
  private inflight = new Map<string, Promise<string | null>>()

  constructor(
    private readonly db: Db,
    private readonly dir: string,
    private readonly fetchFn: FetchFn
  ) {}

  idFor(url: string): string | null {
    const row = this.db.prepare('SELECT id FROM thumbnails WHERE url = ?').get(url) as { id: string } | undefined
    return row?.id ?? null
  }

  pathById(id: string): string | null {
    const row = this.db.prepare('SELECT path FROM thumbnails WHERE id = ?').get(id) as { path: string } | undefined
    return row?.path ?? null
  }

  /** Downloads `url` once and returns its thumbnail ID, or null if it can't be fetched. Never throws. */
  cache(url: string | undefined | null): Promise<string | null> {
    if (!url) return Promise.resolve(null)
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return Promise.resolve(null)
    }
    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) return Promise.resolve(null)
    const existing = this.idFor(url)
    if (existing) return Promise.resolve(existing)
    let p = this.inflight.get(url)
    if (!p) {
      p = this.download(url).finally(() => this.inflight.delete(url))
      this.inflight.set(url, p)
    }
    return p
  }

  private async download(url: string): Promise<string | null> {
    try {
      const res = await this.fetchFn(url)
      if (!res.ok) return null
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const ext = EXT_BY_TYPE[type] ?? 'jpg'
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length === 0 || buf.length > MAX_BYTES) return null
      // Random, not derived from the URL: a page that knows a thumbnail URL can't guess its media:// id.
      const id = randomBytes(16).toString('hex')
      await mkdir(this.dir, { recursive: true })
      const path = join(this.dir, `${id}.${ext}`)
      const tmp = `${path}.tmp`
      await writeFile(tmp, buf)
      await rename(tmp, path)
      this.db
        .prepare('INSERT INTO thumbnails (id, url, path, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(url) DO NOTHING')
        .run(id, url, path, Date.now())
      return this.idFor(url)
    } catch {
      return null
    }
  }

  /** Removes thumbnail files no Library item or History entry references. */
  async prune(): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT id, path FROM thumbnails WHERE id NOT IN (SELECT thumbnail_id FROM library_items WHERE thumbnail_id IS NOT NULL)
         AND id NOT IN (SELECT thumbnail_id FROM history_entries WHERE thumbnail_id IS NOT NULL)`
      )
      .all() as Array<{ id: string; path: string }>
    for (const r of rows) {
      await rm(r.path, { force: true })
      this.db.prepare('DELETE FROM thumbnails WHERE id = ?').run(r.id)
    }
    return rows.length
  }
}
