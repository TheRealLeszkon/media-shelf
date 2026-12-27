import type { JobProgress } from '@shared/types'
import { cleanupJob, createExecutor } from '../jobs/executors'
import type { JobRecord, MainToRunner, RunnerToMain } from '../jobs/protocol'
import { JobQueue, type Executor } from '../jobs/queue'
import { trackedFetch, type FetchFn } from '../net/errors'

// Job runner host: turns main-process messages into queue operations and reports back (design D1).
// Kept free of Electron APIs so it can be tested in-process.

const PROGRESS_INTERVAL_MS = 250
/** Runner HTTP (Internet Archive): the deadline covers only the response headers; bodies may take hours. */
export const HEADERS_TIMEOUT_MS = 60_000
/** A body read that gets no bytes for this long is a stall (main probes; it is not treated as offline). */
export const STALL_TIMEOUT_MS = 30_000
/** How long a job waits for an update-and-retry before failing with downloader_outdated (it holds a slot meanwhile). */
export const UPDATE_WAIT_MS = 10 * 60 * 1000

export interface RunnerHostOptions {
  send: (msg: RunnerToMain) => void
  /** Override the executor (tests); defaults to the real yt-dlp/ffmpeg/HTTP executors. */
  executor?: Executor
  cleanup?: (job: JobRecord) => Promise<void>
  fetchFn?: FetchFn
  updateWaitMs?: number
}

export class RunnerHost {
  private queue: JobQueue | null = null
  private reqId = 0
  private pendingUpdates = new Map<number, (updated: boolean) => void>()
  private updateTimers = new Map<number, NodeJS.Timeout>()
  private ytDlpCount = 0
  private lastProgress = new Map<string, number>()
  private queuedProgress = new Map<string, JobProgress>()
  private flushTimer: NodeJS.Timeout | null = null

  constructor(private readonly opts: RunnerHostOptions) {}

  handle(msg: MainToRunner): void {
    switch (msg.t) {
      case 'init': {
        const send = this.opts.send
        const fetchFn = trackedFetch(this.opts.fetchFn ?? fetch, {
          reportFailure: () => send({ t: 'network', ok: false }),
          reportSuccess: () => send({ t: 'network', ok: true })
        }, { headersTimeoutMs: HEADERS_TIMEOUT_MS, stallTimeoutMs: STALL_TIMEOUT_MS })
        const executor =
          this.opts.executor ??
          createExecutor({
            tools: msg.tools,
            platform: msg.platform,
            cacheDir: msg.cacheDir,
            fetchFn,
            requestUpdate: () => this.requestUpdate(),
            ytDlpActive: (d) => {
              this.ytDlpCount = Math.max(0, this.ytDlpCount + d)
              send({ t: 'ytdlpActive', count: this.ytDlpCount })
            }
          })
        this.queue?.shutdown()
        this.queue = new JobQueue(
          executor,
          {
            state: (id, state, extra) => {
              this.flushProgress(id)
              send({ t: 'state', id, state, ...(extra?.error ? { error: extra.error } : {}), ...(extra?.result ? { result: extra.result } : {}) })
            },
            progress: (id, progress) => this.progress(id, progress),
            title: (id, title) => send({ t: 'title', id, title }),
            networkFailure: () => send({ t: 'network', ok: false }),
            stalled: () => send({ t: 'stalled' })
          },
          this.opts.cleanup ?? cleanupJob
        )
        // While a yt-dlp update is pending, no new yt-dlp job starts (the binary is about to be swapped, and the
        // swap waits for yt-dlp to be idle). Conversions and Internet Archive downloads keep running.
        this.queue.setStartFilter((job) => this.pendingUpdates.size === 0 || job.input.type !== 'youtube')
        this.queue.load(msg.jobs, msg.connectivity)
        send({ t: 'ready' })
        break
      }
      case 'add':
        this.queue?.add(msg.job)
        break
      case 'cancel':
        this.queue?.cancel(msg.id)
        break
      case 'remove':
        this.queue?.remove(msg.ids)
        break
      case 'connectivity':
        this.queue?.setConnectivity(msg.state)
        break
      case 'updateResult':
        this.settleUpdate(msg.reqId, msg.updated)
        break
      case 'shutdown':
        this.queue?.shutdown()
        break
    }
  }

  /**
   * Asks main to update yt-dlp for an outdated-extractor retry. Resolves false (the job then fails with
   * downloader_outdated) if no answer arrives within UPDATE_WAIT_MS.
   */
  requestUpdate(): Promise<boolean> {
    const reqId = ++this.reqId
    return new Promise((resolve) => {
      this.pendingUpdates.set(reqId, resolve)
      const timer = setTimeout(() => this.settleUpdate(reqId, false), this.opts.updateWaitMs ?? UPDATE_WAIT_MS)
      timer.unref?.()
      this.updateTimers.set(reqId, timer)
      this.opts.send({ t: 'requestUpdate', reqId })
    })
  }

  get updatePending(): boolean {
    return this.pendingUpdates.size > 0
  }

  private settleUpdate(reqId: number, updated: boolean): void {
    const resolve = this.pendingUpdates.get(reqId)
    if (!resolve) return // already timed out or answered
    this.pendingUpdates.delete(reqId)
    clearTimeout(this.updateTimers.get(reqId))
    this.updateTimers.delete(reqId)
    resolve(updated)
    this.queue?.kick() // held-back yt-dlp jobs may start now
  }

  /** Throttles progress to ~4 messages per second per job, always delivering the latest value. */
  private progress(id: string, progress: JobProgress): void {
    const now = Date.now()
    const last = this.lastProgress.get(id) ?? 0
    if (now - last >= PROGRESS_INTERVAL_MS) {
      this.lastProgress.set(id, now)
      this.queuedProgress.delete(id)
      this.opts.send({ t: 'progress', id, progress })
      return
    }
    this.queuedProgress.set(id, progress)
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null
      for (const jobId of [...this.queuedProgress.keys()]) this.flushProgress(jobId)
    }, PROGRESS_INTERVAL_MS)
  }

  private flushProgress(id: string): void {
    const p = this.queuedProgress.get(id)
    if (!p) return
    this.queuedProgress.delete(id)
    this.lastProgress.set(id, Date.now())
    this.opts.send({ t: 'progress', id, progress: p })
  }
}
