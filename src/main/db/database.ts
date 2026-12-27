import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS, type Migration } from './migrations'

export type Db = DatabaseSync

/** Opens (or creates) the database with WAL and runs pending migrations. Use ':memory:' in tests. */
export function openDatabase(path: string, migrations: Migration[] = MIGRATIONS): Db {
  const db = new DatabaseSync(path)
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA busy_timeout = 2000')
  migrate(db, migrations)
  return db
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null } | undefined
  return row?.v ?? 0
}

/** Applies every migration newer than the recorded version. Safe to call repeatedly. */
export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
  const current = schemaVersion(db)
  const pending = [...migrations].sort((a, b) => a.version - b.version).filter((m) => m.version > current)
  for (const m of pending) {
    transaction(db, () => {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, Date.now())
    })
  }
  return schemaVersion(db)
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

/**
 * Turns free text into an FTS5 prefix query ("lofi bea" -> "lofi"* "bea"*), or null if it has no word characters.
 * Quoting each token keeps FTS5 operators in user input from being interpreted.
 */
export function ftsQuery(text: string | undefined): string | null {
  if (!text) return null
  const tokens = text
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  if (tokens.length === 0) return null
  return tokens.map((t) => `"${t.replaceAll('"', '""')}"*`).join(' ')
}
