// Versioned schema migrations (design D5). Each migration runs once, in order, inside a transaction.
// Never edit a shipped migration; add a new one with the next version number.

export interface Migration {
  version: number
  sql: string
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE thumbnails (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE library_items (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        source TEXT NOT NULL,
        source_id TEXT,
        format TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL,
        thumbnail_id TEXT,
        created_at INTEGER NOT NULL,
        missing INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX library_items_created_at ON library_items(created_at);
      CREATE INDEX library_items_kind_created_at ON library_items(kind, created_at);
      CREATE INDEX library_items_title ON library_items(title COLLATE NOCASE);
      CREATE INDEX library_items_size ON library_items(size);

      CREATE VIRTUAL TABLE library_fts USING fts5(
        title, content='library_items', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER library_items_ai AFTER INSERT ON library_items BEGIN
        INSERT INTO library_fts(rowid, title) VALUES (new.rowid, new.title);
      END;
      CREATE TRIGGER library_items_ad AFTER DELETE ON library_items BEGIN
        INSERT INTO library_fts(library_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
      END;
      CREATE TRIGGER library_items_au AFTER UPDATE OF title ON library_items BEGIN
        INSERT INTO library_fts(library_fts, rowid, title) VALUES ('delete', old.rowid, old.title);
        INSERT INTO library_fts(rowid, title) VALUES (new.rowid, new.title);
      END;

      CREATE TABLE history_entries (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        search_text TEXT NOT NULL,
        thumbnail_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX history_entries_created_at ON history_entries(created_at);
      CREATE INDEX history_entries_type_created_at ON history_entries(type, created_at);

      CREATE VIRTUAL TABLE history_fts USING fts5(
        search_text, content='history_entries', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER history_entries_ai AFTER INSERT ON history_entries BEGIN
        INSERT INTO history_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
      END;
      CREATE TRIGGER history_entries_ad AFTER DELETE ON history_entries BEGIN
        INSERT INTO history_fts(history_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
      END;

      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL,
        title TEXT NOT NULL,
        format TEXT NOT NULL,
        preset TEXT,
        input TEXT NOT NULL,
        options TEXT NOT NULL,
        progress TEXT NOT NULL,
        error TEXT,
        output_path TEXT,
        dedupe_key TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX jobs_state ON jobs(state);
      CREATE INDEX jobs_seq ON jobs(seq);

      CREATE TABLE search_cache (
        query TEXT PRIMARY KEY,
        results TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE startup_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        launched_at INTEGER NOT NULL,
        window_visible_ms INTEGER,
        input_ready_ms INTEGER
      );
    `
  },
  {
    // Thumbnail ids used to be sha256(url), so anyone knowing a thumbnail URL could guess its media:// id.
    // Give every cached thumbnail a random id and repoint Library items and History entries (files stay put).
    version: 2,
    sql: `
      CREATE TEMP TABLE thumb_ids AS SELECT id AS old_id, lower(hex(randomblob(16))) AS new_id FROM thumbnails;
      UPDATE library_items SET thumbnail_id = (SELECT new_id FROM thumb_ids WHERE old_id = library_items.thumbnail_id)
        WHERE thumbnail_id IN (SELECT old_id FROM thumb_ids);
      UPDATE history_entries SET thumbnail_id = (SELECT new_id FROM thumb_ids WHERE old_id = history_entries.thumbnail_id)
        WHERE thumbnail_id IN (SELECT old_id FROM thumb_ids);
      UPDATE thumbnails SET id = (SELECT new_id FROM thumb_ids WHERE old_id = thumbnails.id);
      DROP TABLE thumb_ids;
    `
  }
]
