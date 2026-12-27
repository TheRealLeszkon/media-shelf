import type { AppError, Connectivity, JobProgress, JobState } from '@shared/types'
import { AppFailure, appError } from '../errors'
import { OfflineError, StallError } from '../net/errors'
import { emptyProgress, isNetworkJob, type JobRecord, type JobResult } from './protocol'

// Job scheduler (task 7.1/7.2, design D1). Runs inside the job runner utility process.
// State machine: waiting -> running -> completed | failed | cancelled; downloads also move through
// waiting_for_connection and paused when connectivity drops, and back to waiting when it returns.

export const CONCURRENCY = 2

export type AbortReason = 'cancel' | 'pause' | 'shutdown'

export interface ExecContext {
  signal: AbortSignal
  progress(p: JobProgress): void
  title(t: string): void
}

export type Executor = (job: JobRecord, ctx: ExecContext) => Promise<JobResult>

export interface QueueEvents {
  state(id: string, state: JobState, extra?: { error?: AppError; result?: JobResult }): void
  progress(id: string, progress: JobProgress): void
  title(id: string, title: string): void
  /** A job failed because the connection dropped. */
  networkFailure(): void
  /** A download stalled; main probes connectivity (a stall alone never marks the app offline). */
  stalled?(): void
}

/** Consecutive stalls after which a download fails instead of resuming again. */
export const MAX_STALLS = 3

interface Entry {
  job: JobRecord
  controller: AbortController | null
}

export class JobQueue {
  private entries = new Map<string, Entry>()
  private connectivity: Connectivity = 'online'
  private stopped = false
  private stalls = new Map<string, number>()
  private startFilter: ((job: JobRecord) => boolean) | null = null

  constructor(
    private readonly execute: Executor,
    private readonly events: QueueEvents,
    private readonly cleanup: (job: JobRecord) => Promise<void>,
    private readonly concurrency = CONCURRENCY
  ) {}

  /** Loads persisted jobs after a (re)start: interrupted running jobs restart, paused ones resume. */
  load(jobs: JobRecord[], connectivity: Connectivity): void {
    this.connectivity = connectivity
    for (const job of [...jobs].sort((a, b) => a.seq - b.seq)) {
      if (job.state === 'completed' || job.state === 'failed' || job.state === 'cancelled') continue
      this.entries.set(job.id, { job: { ...job }, controller: null })
      const next = this.queuedStateFor(job)
      if (job.state !== next) this.setState(job.id, next)
    }
    this.pump()
  }

  add(job: JobRecord): void {
    if (this.entries.has(job.id) && !this.isFinished(this.entries.get(job.id)!.job.state)) return
    this.entries.set(job.id, { job: { ...job, progress: emptyProgress(), error: undefined }, controller: null })
    this.setState(job.id, this.queuedStateFor(job))
    this.pump()
  }

  cancel(id: string): void {
    const e = this.entries.get(id)
    if (!e || this.isFinished(e.job.state)) return
    if (e.controller) {
      e.controller.abort('cancel' satisfies AbortReason)
      return // the run loop finishes the transition after the process stops
    }
    this.setState(id, 'cancelled', { error: appError('cancelled') })
    void this.cleanup(e.job).catch(() => undefined)
  }

  remove(ids: string[]): void {
    for (const id of ids) {
      const e = this.entries.get(id)
      if (e && this.isFinished(e.job.state)) this.entries.delete(id)
    }
  }

  setConnectivity(state: Connectivity): void {
    if (state === this.connectivity) return
    this.connectivity = state
    for (const e of this.entries.values()) {
      if (!isNetworkJob(e.job)) continue
      if (state === 'offline') {
        if (e.job.state === 'running') e.controller?.abort('pause' satisfies AbortReason)
        else if (e.job.state === 'waiting') this.setState(e.job.id, 'waiting_for_connection')
      } else if (e.job.state === 'paused' || e.job.state === 'waiting_for_connection') {
        this.setState(e.job.id, 'waiting')
      }
    }
    this.pump()
  }

  /**
   * Restricts which waiting jobs may start (e.g. no new yt-dlp jobs while yt-dlp is being updated). Jobs that are
   * held back keep their place; call `kick()` when the restriction is lifted.
   */
  setStartFilter(filter: ((job: JobRecord) => boolean) | null): void {
    this.startFilter = filter
    this.pump()
  }

  /** Re-evaluates what can start now. */
  kick(): void {
    this.pump()
  }

  /** Stops running work without changing persisted states (app quit): jobs resume next start. */
  shutdown(): void {
    this.stopped = true
    for (const e of this.entries.values()) e.controller?.abort('shutdown' satisfies AbortReason)
  }

  list(): JobRecord[] {
    return [...this.entries.values()].map((e) => e.job).sort((a, b) => a.seq - b.seq)
  }

  get runningCount(): number {
    let n = 0
    for (const e of this.entries.values()) if (e.job.state === 'running') n++
    return n
  }

  private queuedStateFor(job: JobRecord): JobState {
    return isNetworkJob(job) && this.connectivity === 'offline' ? 'waiting_for_connection' : 'waiting'
  }

  private isFinished(s: JobState): boolean {
    return s === 'completed' || s === 'failed' || s === 'cancelled'
  }

  private setState(id: string, state: JobState, extra?: { error?: AppError; result?: JobResult }): void {
    const e = this.entries.get(id)
    if (!e) return
    e.job.state = state
    e.job.error = extra?.error
    if (state !== 'running') e.job.progress = state === 'completed' ? { percent: 100, speedBps: null, etaSec: null } : { ...e.job.progress, speedBps: null, etaSec: null }
    this.events.state(id, state, extra)
  }

  private pump(): void {
    if (this.stopped) return
    while (this.runningCount < this.concurrency) {
      const next = this.list().find((j) => j.state === 'waiting' && (!this.startFilter || this.startFilter(j)))
      if (!next) return
      void this.run(next.id)
    }
  }

  private async run(id: string): Promise<void> {
    const e = this.entries.get(id)!
    const controller = new AbortController()
    e.controller = controller
    this.setState(id, 'running')
    e.job.progress = emptyProgress()
    const ctx: ExecContext = {
      signal: controller.signal,
      progress: (p) => {
        if (controller.signal.aborted) return
        e.job.progress = p
        this.events.progress(id, p)
      },
      title: (t) => {
        e.job.title = t
        this.events.title(id, t)
      }
    }
    try {
      const result = await this.execute(e.job, ctx)
      e.controller = null
      if (controller.signal.aborted) throw new Error('aborted')
      e.job.outputPath = result.outputPath
      e.job.title = result.title
      this.stalls.delete(id)
      this.setState(id, 'completed', { result })
    } catch (err) {
      e.controller = null
      const reason = controller.signal.aborted ? (controller.signal.reason as AbortReason) : null
      if (reason === 'shutdown') return
      if (reason === 'cancel') {
        await this.cleanup(e.job).catch(() => undefined)
        this.setState(id, 'cancelled', { error: appError('cancelled') })
      } else if (reason === 'pause') {
        this.setState(id, 'paused')
      } else if (err instanceof StallError && (this.stalls.get(id) ?? 0) + 1 < MAX_STALLS) {
        // Keep partial data and queue the job again (it resumes with a Range request). Main probes connectivity;
        // if the probe confirms offline, the job moves to waiting_for_connection like any other download.
        this.stalls.set(id, (this.stalls.get(id) ?? 0) + 1)
        this.setState(id, this.queuedStateFor(e.job))
        this.events.stalled?.()
      } else if (err instanceof StallError) {
        this.stalls.delete(id)
        await this.cleanup(e.job).catch(() => undefined)
        this.setState(id, 'failed', { error: appError('unknown', 'The download kept stalling: the server stopped sending data. Try again later.') })
        this.events.stalled?.()
      } else if (err instanceof OfflineError || (err instanceof AppFailure && err.appError.code === 'offline')) {
        // Keep partial data: the download resumes when the connection returns.
        this.setState(id, 'paused')
        this.events.networkFailure()
        if (this.connectivity === 'online') {
          // Main will confirm offline (and later online) through setConnectivity; pause other downloads now.
          this.connectivity = 'offline'
          for (const other of this.entries.values()) {
            if (other.job.id !== id && isNetworkJob(other.job)) {
              if (other.job.state === 'running') other.controller?.abort('pause' satisfies AbortReason)
              else if (other.job.state === 'waiting') this.setState(other.job.id, 'waiting_for_connection')
            }
          }
        }
      } else {
        const error = err instanceof AppFailure ? err.appError : appError('unknown')
        await this.cleanup(e.job).catch(() => undefined)
        this.setState(id, 'failed', { error })
      }
    } finally {
      this.pump()
    }
  }
}
