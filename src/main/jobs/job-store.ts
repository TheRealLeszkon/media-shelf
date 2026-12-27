import type { AppError, ConversionPreset, JobKind, JobProgress, JobSource, JobState, MediaFormat } from '@shared/types'
import { transaction, type Db } from '../db/database'
import { emptyProgress, type JobInput, type JobOptions, type JobRecord } from './protocol'

// Persists the queue in SQLite so it survives quitting and runner crashes (job-queue spec, design D1).

interface Row {
  id: string
  seq: number
  kind: string
  source: string
  state: string
  title: string
  format: string
  preset: string | null
  input: string
  options: string
  progress: string
  error: string | null
  output_path: string | null
  dedupe_key: string | null
  created_at: number
  updated_at: number
}

function fromRow(r: Row): JobRecord {
  const stored = JSON.parse(r.input) as { input: JobInput; request: JobRecord['request'] }
  return {
    id: r.id,
    seq: r.seq,
    kind: r.kind as JobKind,
    source: r.source as JobSource,
    state: r.state as JobState,
    title: r.title,
    format: r.format as MediaFormat,
    ...(r.preset ? { preset: r.preset as ConversionPreset } : {}),
    progress: r.progress ? (JSON.parse(r.progress) as JobProgress) : emptyProgress(),
    ...(r.error ? { error: JSON.parse(r.error) as AppError } : {}),
    ...(r.output_path ? { outputPath: r.output_path } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    input: stored.input,
    request: stored.request,
    options: JSON.parse(r.options) as JobOptions,
    dedupeKey: r.dedupe_key
  }
}

export class JobStore {
  constructor(private readonly db: Db) {}

  nextSeq(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM jobs').get() as { s: number }
    return row.s
  }

  insert(job: JobRecord): void {
    this.insertMany([job])
  }

  /** Inserts several jobs in one transaction with one prepared statement (large playlists stay fast). */
  insertMany(jobs: JobRecord[]): void {
    if (jobs.length === 0) return
    const stmt = this.db.prepare(
      `INSERT INTO jobs (id, seq, kind, source, state, title, format, preset, input, options, progress, error, output_path, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    transaction(this.db, () => {
      for (const job of jobs) this.insertWith(stmt, job)
    })
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id)
  }

  private insertWith(stmt: ReturnType<Db['prepare']>, job: JobRecord): void {
    stmt
      .run(
        job.id,
        job.seq,
        job.kind,
        job.source,
        job.state,
        job.title,
        job.format,
        job.preset ?? null,
        JSON.stringify({ input: job.input, request: job.request }),
        JSON.stringify(job.options),
        JSON.stringify(job.progress),
        job.error ? JSON.stringify(job.error) : null,
        job.outputPath ?? null,
        job.dedupeKey,
        job.createdAt,
        job.updatedAt
      )
  }

  save(job: JobRecord): void {
    this.db
      .prepare('UPDATE jobs SET state = ?, title = ?, progress = ?, error = ?, output_path = ?, updated_at = ? WHERE id = ?')
      .run(job.state, job.title, JSON.stringify(job.progress), job.error ? JSON.stringify(job.error) : null, job.outputPath ?? null, job.updatedAt, job.id)
  }

  all(): JobRecord[] {
    return (this.db.prepare('SELECT * FROM jobs ORDER BY seq').all() as unknown as Row[]).map(fromRow)
  }

  deleteFinished(): string[] {
    const rows = this.db.prepare("SELECT id FROM jobs WHERE state IN ('completed', 'failed', 'cancelled')").all() as Array<{ id: string }>
    this.db.exec("DELETE FROM jobs WHERE state IN ('completed', 'failed', 'cancelled')")
    return rows.map((r) => r.id)
  }
}
