import type { MainToRunner, RunnerToMain } from './protocol'

// Keeps the job runner utility process alive (design D1): restarts it with backoff after a crash; the
// restarted runner reloads the queue from SQLite via JobService.attachRunner.

export interface ChildLike {
  postMessage(msg: unknown): void
  on(event: 'message', cb: (msg: unknown) => void): unknown
  on(event: 'exit', cb: (code: number) => void): unknown
  on(event: 'spawn', cb: () => void): unknown
  kill(): boolean
}

export interface SupervisorOptions {
  fork: () => ChildLike
  onMessage: (msg: RunnerToMain) => void
  /** Called each time a runner process is up; send it `init`. */
  onStart: (post: (msg: MainToRunner) => void) => void
  onExit?: (code: number) => void
  baseDelayMs?: number
  maxDelayMs?: number
  /** A runner that lived this long resets the backoff. */
  stableMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
}

export class RunnerSupervisor {
  private child: ChildLike | null = null
  private stopped = false
  private failures = 0
  private startedAt = 0

  constructor(private readonly opts: SupervisorOptions) {}

  start(): void {
    if (this.stopped) return
    const child = this.opts.fork()
    this.child = child
    this.startedAt = Date.now()
    child.on('spawn', () => {
      if (this.child !== child) return
      this.opts.onStart((msg) => child.postMessage(msg))
    })
    child.on('message', (msg) => {
      if (this.child === child) this.opts.onMessage(msg as RunnerToMain)
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      this.child = null
      this.opts.onExit?.(code)
      if (this.stopped) return
      if (Date.now() - this.startedAt > (this.opts.stableMs ?? 60_000)) this.failures = 0
      const delay = Math.min((this.opts.baseDelayMs ?? 500) * 2 ** this.failures, this.opts.maxDelayMs ?? 30_000)
      this.failures++
      const timer = this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
      timer(() => this.start(), delay)
    })
  }

  post(msg: MainToRunner): void {
    this.child?.postMessage(msg)
  }

  get running(): boolean {
    return this.child !== null
  }

  /** Graceful stop on quit: the runner stops child processes; jobs keep their states for next start. */
  stop(): void {
    this.stopped = true
    const child = this.child
    if (!child) return
    child.postMessage({ t: 'shutdown' } satisfies MainToRunner)
    setTimeout(() => child.kill(), 1500).unref?.()
  }
}
