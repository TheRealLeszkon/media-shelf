// Test-only helpers shared by job tests (not imported by production code).
import type { JobState } from '@shared/types'
import { AppFailure } from '../errors'
import { emptyProgress, type JobRecord, type JobResult } from './protocol'
import type { ExecContext, Executor } from './queue'

let seq = 0

export function makeJob(over: Partial<JobRecord> & { id: string }): JobRecord {
  seq++
  const kind = over.kind ?? 'download'
  return {
    kind,
    source: kind === 'download' ? 'youtube' : 'local',
    state: 'waiting',
    title: over.id,
    format: 'mp3',
    progress: emptyProgress(),
    createdAt: seq,
    updatedAt: seq,
    seq,
    input: kind === 'download' ? { type: 'youtube', url: `https://www.youtube.com/watch?v=${over.id}`, videoId: over.id } : { type: 'conversion', inputPath: `/in/${over.id}.mov`, preset: 'mp3_320', output: 'download_folder' },
    options: { destFolder: '/dl', mp3Bitrate: 320, mp4MaxHeight: 1080 },
    request: { download: { link: { input: over.id, kind: 'youtube_video', url: `https://www.youtube.com/watch?v=${over.id}`, videoId: over.id }, format: 'mp3' } },
    dedupeKey: null,
    ...over
  }
}

interface Pending {
  job: JobRecord
  ctx: ExecContext
  resolve(r: JobResult): void
  reject(e: unknown): void
}

/** An executor whose runs are completed manually by the test. Aborts reject like a killed process. */
export class ControlledExecutor {
  pending = new Map<string, Pending>()
  started: string[] = []

  executor: Executor = (job, ctx) =>
    new Promise<JobResult>((resolve, reject) => {
      this.started.push(job.id)
      this.pending.set(job.id, { job, ctx, resolve, reject })
      ctx.signal.addEventListener('abort', () => {
        this.pending.delete(job.id)
        reject(new Error('killed'))
      })
    })

  running(): string[] {
    return [...this.pending.keys()]
  }

  complete(id: string, over: Partial<JobResult> = {}): void {
    const p = this.pending.get(id)
    if (!p) throw new Error(`${id} is not running`)
    this.pending.delete(id)
    p.resolve({ outputPath: `/dl/${p.job.title}.mp3`, title: p.job.title, sizeBytes: 1234, format: 'mp3', mediaKind: 'audio', sourceId: id, thumbnailUrl: null, ...over })
  }

  fail(id: string, err: unknown = AppFailure.of('video_unavailable')): void {
    const p = this.pending.get(id)
    if (!p) throw new Error(`${id} is not running`)
    this.pending.delete(id)
    p.reject(err)
  }

  ctx(id: string): ExecContext {
    return this.pending.get(id)!.ctx
  }
}

export const tick = () => new Promise((r) => setTimeout(r, 0))

export function statesOf(jobs: Array<{ id: string; state: JobState }>): Record<string, JobState> {
  return Object.fromEntries(jobs.map((j) => [j.id, j.state]))
}
