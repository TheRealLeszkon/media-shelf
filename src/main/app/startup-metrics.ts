import type { StartupMetrics } from '@shared/types'
import type { Db } from '../db/database'

// Startup marks (task 2.7, design D10): launch, window shown, input ready, written to SQLite per start.

export class StartupMetricsRecorder {
  private rowId: number | null = null

  constructor(
    private readonly db: Db,
    private readonly launchedAt: number,
    private readonly now: () => number = Date.now
  ) {}

  /** Creates this start's row. Call once SQLite is open. */
  begin(): void {
    const r = this.db.prepare('INSERT INTO startup_metrics (launched_at) VALUES (?)').run(Math.round(this.launchedAt))
    this.rowId = Number(r.lastInsertRowid)
    // Keep a bounded log of previous starts.
    this.db.prepare('DELETE FROM startup_metrics WHERE id <= ?').run(this.rowId - 50)
  }

  markWindowVisible(): void {
    this.mark('window_visible_ms')
  }

  /** Idempotent: only the first call of a start counts (the renderer may call it again after reloads). */
  markInputReady(): void {
    this.mark('input_ready_ms')
  }

  private mark(column: 'window_visible_ms' | 'input_ready_ms'): void {
    if (this.rowId === null) return
    const ms = Math.max(0, Math.round(this.now() - this.launchedAt))
    this.db.prepare(`UPDATE startup_metrics SET ${column} = ? WHERE id = ? AND ${column} IS NULL`).run(ms, this.rowId)
  }

  /** The latest start's values. */
  latest(): StartupMetrics {
    const row = this.db
      .prepare('SELECT launched_at, window_visible_ms, input_ready_ms FROM startup_metrics ORDER BY id DESC LIMIT 1')
      .get() as { launched_at: number; window_visible_ms: number | null; input_ready_ms: number | null } | undefined
    if (!row) return { launchedAt: Math.round(this.launchedAt), windowVisibleMs: null, inputReadyMs: null }
    return { launchedAt: row.launched_at, windowVisibleMs: row.window_visible_ms, inputReadyMs: row.input_ready_ms }
  }
}
