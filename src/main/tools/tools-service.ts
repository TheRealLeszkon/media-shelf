import type { Connectivity, Result, ToolInfo } from '@shared/types'
import { appError } from '../errors'
import type { SettingsStore } from '../settings/settings-store'
import { isCheckDue, type UpdateOutcome } from './ytdlp-updater'

// Tool info for Settings and the yt-dlp update schedule (tasks 3.3, 8.4).

export interface Updater {
  check(): Promise<UpdateOutcome>
  readonly updating: boolean
}

export class ToolsService {
  private versions: { ytDlp: string | null; ffmpeg: string | null } = { ytDlp: null, ffmpeg: null }

  constructor(
    private readonly deps: {
      settings: SettingsStore
      updater: Updater
      connectivity: () => Connectivity
      ytDlpVersion: () => Promise<string | null>
      ffmpegVersion: () => Promise<string | null>
      changed: (info: ToolInfo) => void
      now?: () => number
    }
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  info(): ToolInfo {
    const times = this.deps.settings.getToolTimes()
    return {
      ytDlpVersion: this.versions.ytDlp,
      ffmpegVersion: this.versions.ffmpeg,
      ytDlpUpdatedAt: times.ytDlpUpdatedAt,
      ytDlpCheckedAt: times.ytDlpCheckedAt,
      updateInProgress: this.deps.updater.updating
    }
  }

  /** Reads tool versions asynchronously (after first paint). */
  async refreshVersions(): Promise<ToolInfo> {
    const [ytDlp, ffmpeg] = await Promise.all([this.deps.ytDlpVersion(), this.deps.ffmpegVersion()])
    this.versions = { ytDlp, ffmpeg }
    const info = this.info()
    this.deps.changed(info)
    return info
  }

  /** Manual "Check for yt-dlp update" and the outdated-extractor retry path. */
  async checkYtDlpUpdate(): Promise<Result<ToolInfo, 'offline' | 'unknown'>> {
    if (this.deps.connectivity() === 'offline') return { ok: false, error: appError('offline') }
    const outcome = await this.runCheck()
    const info = this.info()
    if (outcome.status === 'offline') return { ok: false, error: appError('offline') }
    if (outcome.status === 'failed') return { ok: false, error: appError('unknown', 'Couldn’t update yt-dlp right now. It will try again later.') }
    return { ok: true, value: info }
  }

  private async runCheck(): Promise<UpdateOutcome> {
    this.deps.changed({ ...this.info(), updateInProgress: true })
    const outcome = await this.deps.updater.check()
    const now = this.now()
    if (outcome.status === 'updated') {
      this.deps.settings.setToolTimes({ ytDlpUpdatedAt: now, ytDlpCheckedAt: now })
      this.versions.ytDlp = outcome.version
    } else if (outcome.status === 'current') {
      this.deps.settings.setToolTimes({ ytDlpCheckedAt: now })
      if (outcome.version) this.versions.ytDlp = outcome.version
    }
    this.deps.changed(this.info())
    return outcome
  }

  /** Runs the background check if online and the last check is at least 24 h old. */
  async maybeDailyCheck(): Promise<void> {
    if (this.deps.connectivity() === 'offline') return
    if (!isCheckDue(this.deps.settings.getToolTimes().ytDlpCheckedAt, this.now())) return
    await this.checkYtDlpUpdate()
  }

  /** For the job runner's update-and-retry: true only if a newer yt-dlp was installed. */
  async updateForRetry(): Promise<boolean> {
    if (this.deps.connectivity() === 'offline') return false
    return (await this.runCheck()).status === 'updated'
  }
}
