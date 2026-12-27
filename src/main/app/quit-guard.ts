import type { Job } from '@shared/types'

// Quit confirmation with active jobs (job-queue spec, task 7.3 main side).

export function quitPrompt(jobs: Pick<Job, 'state' | 'kind'>[]): { message: string; detail: string } | null {
  const running = jobs.filter((j) => j.state === 'running')
  if (running.length === 0) return null
  const downloads = running.filter((j) => j.kind === 'download').length
  const conversions = running.length - downloads
  const parts: string[] = []
  if (downloads) parts.push(`${downloads} download${downloads > 1 ? 's' : ''}`)
  if (conversions) parts.push(`${conversions} conversion${conversions > 1 ? 's' : ''}`)
  const subject = parts.join(' and ')
  const plural = running.length > 1
  return {
    message: `${subject} ${plural ? 'are' : 'is'} still running. Quit anyway?`,
    detail: `${plural ? 'They' : 'It'} will resume automatically the next time you open media-shelf.`
  }
}

/**
 * Wraps before-quit / window close: prevents the first quit while jobs run, asks asynchronously (the main
 * process never blocks on a modal), and quits for real only after confirmation.
 */
export class QuitGuard {
  private confirmed = false
  private asking = false

  constructor(
    private readonly listJobs: () => Pick<Job, 'state' | 'kind'>[],
    private readonly confirm: (prompt: { message: string; detail: string }) => Promise<boolean>,
    private readonly quit: () => void
  ) {}

  /** Returns true if the quit may proceed now; otherwise it called preventDefault and will quit later if confirmed. */
  intercept(event: { preventDefault(): void }): boolean {
    if (this.confirmed) return true
    const prompt = quitPrompt(this.listJobs())
    if (!prompt) return true
    event.preventDefault()
    if (this.asking) return false
    this.asking = true
    void this.confirm(prompt)
      .then((yes) => {
        if (!yes) return
        this.confirmed = true
        this.quit()
      })
      .finally(() => {
        this.asking = false
      })
    return false
  }
}
