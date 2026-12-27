import type {
  AppError,
  Connectivity,
  ConversionOutput,
  ConversionPreset,
  ConversionRequest,
  DownloadRequest,
  Job,
  JobProgress,
  JobState,
  MediaFormat,
  MediaKind,
  Mp3Bitrate,
  Mp4MaxHeight
} from '@shared/types'
import type { ToolPaths } from '../tools/paths'

// Messages between the main process and the job runner utility process (design D1).
// Main owns SQLite and is the source of truth; the runner owns scheduling and child processes.

export type JobInput =
  | { type: 'youtube'; url: string; videoId: string }
  /** `file` null: pick the best file for the format when the job runs. */
  | { type: 'archive'; archiveId: string; file: string | null }
  | { type: 'conversion'; inputPath: string; preset: ConversionPreset; output: ConversionOutput }
  /**
   * A playlist ("all") or Internet Archive item added while its contents couldn't be listed (offline). Main keeps
   * it as waiting_for_connection and, once online, expands it into one job per video / preselected file. Never sent
   * to the runner.
   */
  | { type: 'deferred'; request: DownloadRequest }

/** Settings captured when the job was added, so Retry uses the same settings (job-queue spec). */
export interface JobOptions {
  destFolder: string
  mp3Bitrate: Mp3Bitrate
  mp4MaxHeight: Mp4MaxHeight
}

/** The full job record shared by main (persisted) and runner (scheduled). */
export interface JobRecord extends Job {
  seq: number
  input: JobInput
  options: JobOptions
  /**
   * The request that re-creates exactly this job (History "Retry"). When one pasted link expands into several jobs,
   * each job keeps its own single-video / single-file request rather than the whole playlist or item.
   */
  request: { download: DownloadRequest } | { conversion: ConversionRequest }
  /** Duplicate-detection key: canonical link + format. */
  dedupeKey: string | null
}

export interface JobResult {
  outputPath: string
  title: string
  sizeBytes: number
  /** File extension, e.g. mp3 / mp4. */
  format: string
  mediaKind: MediaKind
  sourceId: string | null
  thumbnailUrl: string | null
}

export type MainToRunner =
  | { t: 'init'; jobs: JobRecord[]; connectivity: Connectivity; tools: ToolPaths; platform: NodeJS.Platform; cacheDir: string }
  | { t: 'add'; job: JobRecord }
  | { t: 'cancel'; id: string }
  | { t: 'remove'; ids: string[] }
  | { t: 'connectivity'; state: Connectivity }
  | { t: 'updateResult'; reqId: number; updated: boolean }
  | { t: 'shutdown' }

export type RunnerToMain =
  | { t: 'ready' }
  | { t: 'state'; id: string; state: JobState; error?: AppError; result?: JobResult }
  | { t: 'progress'; id: string; progress: JobProgress }
  | { t: 'title'; id: string; title: string }
  /** A network request in the runner succeeded (true) or failed at the connection level (false). */
  | { t: 'network'; ok: boolean }
  /** A download stalled (no bytes for a while): main should probe connectivity rather than assume offline. */
  | { t: 'stalled' }
  /** Number of yt-dlp processes currently running (the updater swaps only at 0). */
  | { t: 'ytdlpActive'; count: number }
  /** A job hit an extraction failure: update yt-dlp, then answer with updateResult. */
  | { t: 'requestUpdate'; reqId: number }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; message: string }

export const FINISHED_STATES: readonly JobState[] = ['completed', 'failed', 'cancelled']
export const ACTIVE_STATES: readonly JobState[] = ['waiting', 'waiting_for_connection', 'running', 'paused']

export function isDeferred(job: { input: JobInput }): boolean {
  return job.input.type === 'deferred'
}

export function isNetworkJob(job: { kind: string }): boolean {
  return job.kind === 'download'
}

export function emptyProgress(): JobProgress {
  return { percent: null, speedBps: null, etaSec: null }
}

export type { MediaFormat }
