import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute } from 'node:path'
import type {
  AddDownloadsResult,
  AppError,
  Connectivity,
  ConversionPreset,
  ConversionRequest,
  DownloadRequest,
  Job,
  JobState,
  MediaFormat,
  Result
} from '@shared/types'
import { appError } from '../errors'
import { presetExtension } from '../ffmpeg/ffmpeg'
import type { HistoryStore } from '../history/history-store'
import type { LibraryStore } from '../library/library-store'
import type { ThumbnailCache } from '../library/thumbnails'
import { archiveFileUrl, archiveItemUrl, watchUrl } from '../links/parse'
import type { SettingsStore } from '../settings/settings-store'
import { throttle } from '../ipc/throttle'
import { JobStore } from './job-store'
import { ACTIVE_STATES, emptyProgress, FINISHED_STATES, isNetworkJob, type JobInput, type JobRecord, type JobResult, type MainToRunner, type RunnerToMain } from './protocol'
import type { Db } from '../db/database'

// Main-process side of the queue (tasks 7.1-7.3, 8.9, 9.3, 11.1): validates requests, persists jobs, talks to
// the runner, and turns completions into Library and History entries.

const PRESETS: readonly ConversionPreset[] = ['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio']
const FORMATS: readonly MediaFormat[] = ['mp3', 'mp4']
export const JOBS_CHANGED_THROTTLE_MS = 250

export interface PlaylistEntry {
  videoId: string
  title: string
}

export interface JobServiceDeps {
  db: Db
  settings: SettingsStore
  library: LibraryStore
  history: HistoryStore
  thumbnails: Pick<ThumbnailCache, 'cache'>
  connectivity: () => Connectivity
  /** Lists a playlist's videos (yt-dlp, no YouTube API). null when it can't be listed (e.g. offline). */
  resolvePlaylist: (playlistId: string) => Promise<PlaylistEntry[] | null>
  /** Updates yt-dlp for an outdated-extractor retry; resolves true if a newer version was installed. */
  updateYtDlp: () => Promise<boolean>
  emit: {
    jobs: (jobs: Job[]) => void
    library: () => void
    history: () => void
    settingsChanged: () => void
  }
  now?: () => number
  throttleMs?: number
}

export function toJob(r: JobRecord): Job {
  const job: Job = {
    id: r.id,
    kind: r.kind,
    source: r.source,
    state: r.state,
    title: r.title,
    format: r.format,
    progress: r.progress,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt
  }
  if (r.preset) job.preset = r.preset
  if (r.outputPath) job.outputPath = r.outputPath
  if (r.error) job.error = r.error
  return job
}

export class JobService {
  private readonly store: JobStore
  private readonly jobs = new Map<string, JobRecord>()
  private post: ((msg: MainToRunner) => void) | null = null
  private ytDlpActive = 0
  private readonly emitJobs: ReturnType<typeof throttle>

  constructor(private readonly deps: JobServiceDeps) {
    this.store = new JobStore(deps.db)
    for (const j of this.store.all()) {
      // No runner exists yet at startup: a job persisted as running was interrupted and will restart.
      if (j.state === 'running') {
        j.state = 'waiting'
        j.progress = emptyProgress()
        this.store.save(j)
      }
      this.jobs.set(j.id, j)
    }
    this.emitJobs = throttle(() => deps.emit.jobs(this.list()), deps.throttleMs ?? JOBS_CHANGED_THROTTLE_MS)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => a.seq - b.seq).map(toJob)
  }

  /** Jobs currently running (drives the quit confirmation). */
  runningCount(): number {
    let n = 0
    for (const j of this.jobs.values()) if (j.state === 'running') n++
    return n
  }

  get ytDlpIdle(): boolean {
    return this.ytDlpActive === 0
  }

  /** Called when a (re)started runner is ready to receive messages: hands it every unfinished job from SQLite. */
  attachRunner(post: (msg: MainToRunner) => void, init: Omit<Extract<MainToRunner, { t: 'init' }>, 't' | 'jobs' | 'connectivity'>): void {
    this.post = post
    this.ytDlpActive = 0
    const active = this.store.all().filter((j) => ACTIVE_STATES.includes(j.state))
    post({ t: 'init', jobs: active, connectivity: this.deps.connectivity(), ...init })
  }

  detachRunner(): void {
    this.post = null
    this.ytDlpActive = 0
  }

  setConnectivity(state: Connectivity): void {
    this.post?.({ t: 'connectivity', state })
  }

  // ----- requests from the renderer -----

  async addDownloads(requests: DownloadRequest[]): Promise<AddDownloadsResult> {
    const added: Job[] = []
    const duplicates: string[] = []
    if (!Array.isArray(requests)) return { added, duplicates }
    const settings = this.deps.settings.get()
    const activeKeys = new Set([...this.jobs.values()].filter((j) => ACTIVE_STATES.includes(j.state) && j.dedupeKey).map((j) => j.dedupeKey!))
    let lastFormat: MediaFormat | null = null

    for (const req of requests) {
      if (!req || !req.link || !FORMATS.includes(req.format)) continue
      lastFormat = req.format
      const planned = await this.plan(req)
      if (planned.length === 0) continue // malformed link: nothing to queue
      let anyAdded = false
      let anyDup = false
      for (const p of planned) {
        const key = `${p.key}|${req.format}`
        if (activeKeys.has(key)) {
          anyDup = true
          continue
        }
        activeKeys.add(key)
        const record = this.create({
          kind: 'download',
          source: p.input.type === 'archive' ? 'archive' : 'youtube',
          title: p.title,
          format: req.format,
          input: p.input,
          options: { destFolder: settings.downloadFolder, mp3Bitrate: settings.mp3Bitrate, mp4MaxHeight: settings.mp4MaxHeight },
          request: { download: req },
          dedupeKey: key
        })
        added.push(toJob(record))
        anyAdded = true
      }
      if (anyDup && !anyAdded) duplicates.push(req.link.input)
    }
    // Remember the last format used when adding downloads (app-settings spec: Remembered format).
    if (lastFormat && lastFormat !== settings.defaultFormat) {
      this.deps.settings.update({ defaultFormat: lastFormat })
      this.deps.emit.settingsChanged()
    }
    return { added, duplicates }
  }

  addConversions(requests: ConversionRequest[]): Job[] {
    const out: Job[] = []
    if (!Array.isArray(requests)) return out
    const settings = this.deps.settings.get()
    for (const req of requests) {
      if (!req || typeof req.inputPath !== 'string' || !isAbsolute(req.inputPath) || !PRESETS.includes(req.preset)) continue
      const output = req.output === 'next_to_original' ? 'next_to_original' : 'download_folder'
      const record = this.create({
        kind: 'conversion',
        source: 'local',
        title: basename(req.inputPath, extname(req.inputPath)),
        format: presetExtension(req.preset),
        preset: req.preset,
        input: { type: 'conversion', inputPath: req.inputPath, preset: req.preset, output },
        options: {
          destFolder: output === 'next_to_original' ? dirname(req.inputPath) : settings.downloadFolder,
          mp3Bitrate: settings.mp3Bitrate,
          mp4MaxHeight: settings.mp4MaxHeight
        },
        request: { conversion: { inputPath: req.inputPath, preset: req.preset, output } },
        dedupeKey: null
      })
      out.push(toJob(record))
    }
    return out
  }

  cancel(id: string): void {
    const job = this.jobs.get(String(id))
    if (!job || FINISHED_STATES.includes(job.state)) return
    if (this.post) this.post({ t: 'cancel', id: job.id })
    else this.applyState(job.id, 'cancelled', { error: appError('cancelled') })
  }

  retry(id: string): Result<Job, 'not_found'> {
    const job = this.jobs.get(String(id))
    if (!job) return { ok: false, error: appError('not_found') }
    if (job.state !== 'failed' && job.state !== 'cancelled') return { ok: true, value: toJob(job) }
    job.state = isNetworkJob(job) && this.deps.connectivity() === 'offline' ? 'waiting_for_connection' : 'waiting'
    job.progress = emptyProgress()
    delete job.error
    delete job.outputPath
    job.updatedAt = this.now()
    this.store.save(job)
    const queued = toJob(job)
    this.post?.({ t: 'add', job })
    this.emitJobs()
    return { ok: true, value: queued }
  }

  clearFinished(): void {
    const ids = this.store.deleteFinished()
    for (const id of ids) this.jobs.delete(id)
    this.post?.({ t: 'remove', ids })
    this.emitJobs()
  }

  // ----- messages from the runner -----

  handleRunnerMessage(msg: RunnerToMain): void {
    switch (msg.t) {
      case 'state':
        this.applyState(msg.id, msg.state, { error: msg.error, result: msg.result })
        break
      case 'progress': {
        const job = this.jobs.get(msg.id)
        if (!job || job.state !== 'running') return
        job.progress = msg.progress
        this.emitJobs()
        break
      }
      case 'title': {
        const job = this.jobs.get(msg.id)
        if (!job) return
        job.title = msg.title
        this.store.save(job)
        this.emitJobs()
        break
      }
      case 'ytdlpActive':
        this.ytDlpActive = msg.count
        break
      case 'requestUpdate':
        void this.deps
          .updateYtDlp()
          .catch(() => false)
          .then((updated) => this.post?.({ t: 'updateResult', reqId: msg.reqId, updated }))
        break
      default:
        break
    }
  }

  /** Forces pending jobs:changed events out (e.g. before quit). */
  flush(): void {
    this.emitJobs.flush()
  }

  // ----- internals -----

  private create(p: { kind: Job['kind']; source: Job['source']; title: string; format: MediaFormat; preset?: ConversionPreset; input: JobInput; options: JobRecord['options']; request: JobRecord['request']; dedupeKey: string | null }): JobRecord {
    const now = this.now()
    const record: JobRecord = {
      id: randomUUID(),
      seq: this.store.nextSeq(),
      kind: p.kind,
      source: p.source,
      state: p.kind === 'download' && this.deps.connectivity() === 'offline' ? 'waiting_for_connection' : 'waiting',
      title: p.title,
      format: p.format,
      ...(p.preset ? { preset: p.preset } : {}),
      progress: emptyProgress(),
      createdAt: now,
      updatedAt: now,
      input: p.input,
      options: p.options,
      request: p.request,
      dedupeKey: p.dedupeKey
    }
    this.store.insert(record)
    this.jobs.set(record.id, record)
    this.post?.({ t: 'add', job: record })
    this.emitJobs()
    return record
  }

  /** Expands one request into concrete download inputs. Paste never uses the YouTube API (yt-dlp lists playlists). */
  private async plan(req: DownloadRequest): Promise<Array<{ key: string; title: string; input: JobInput }>> {
    const l = req.link
    const hint = typeof req.titleHint === 'string' && req.titleHint.trim() ? req.titleHint.trim() : null
    const video = (videoId: string, title?: string) => ({
      key: watchUrl(videoId),
      title: title ?? hint ?? `YouTube video ${videoId}`,
      input: { type: 'youtube' as const, url: watchUrl(videoId), videoId }
    })
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id)
    const validArchive = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id)

    switch (l.kind) {
      case 'youtube_video':
        return validId(l.videoId) ? [video(l.videoId)] : []
      case 'youtube_video_in_playlist':
      case 'youtube_playlist': {
        const wantAll = l.kind === 'youtube_playlist' ? req.playlistChoice !== 'video' : req.playlistChoice === 'all'
        if (!wantAll || !l.playlistId) return validId(l.videoId) ? [video(l.videoId)] : []
        const entries = await this.deps.resolvePlaylist(l.playlistId).catch(() => null)
        if (!entries || entries.length === 0) return validId(l.videoId) ? [video(l.videoId)] : []
        return entries.filter((e) => validId(e.videoId)).map((e) => video(e.videoId, e.title))
      }
      case 'archive_file':
        if (!validArchive(l.archiveId) || typeof l.archiveFile !== 'string') return []
        return [{ key: archiveFileUrl(l.archiveId, l.archiveFile), title: hint ?? basename(l.archiveFile), input: { type: 'archive', archiveId: l.archiveId, file: l.archiveFile } }]
      case 'archive_item': {
        if (!validArchive(l.archiveId)) return []
        const id = l.archiveId
        const files = Array.isArray(req.archiveFiles) ? req.archiveFiles.filter((f): f is string => typeof f === 'string' && f.length > 0) : []
        if (files.length === 0) return [{ key: archiveItemUrl(id), title: hint ?? id, input: { type: 'archive', archiveId: id, file: null } }]
        return files.map((f) => ({ key: archiveFileUrl(id, f), title: basename(f), input: { type: 'archive' as const, archiveId: id, file: f } }))
      }
      default:
        return []
    }
  }

  private applyState(id: string, state: JobState, extra: { error?: AppError; result?: JobResult }): void {
    const job = this.jobs.get(id)
    if (!job) return
    const prev = job.state
    job.state = state
    job.updatedAt = this.now()
    if (state === 'running') job.progress = emptyProgress()
    if (state === 'completed') job.progress = { percent: 100, speedBps: null, etaSec: null }
    if (state !== 'running' && state !== 'completed') job.progress = { ...job.progress, speedBps: null, etaSec: null }
    if (extra.error) job.error = extra.error
    else if (state !== 'failed' && state !== 'cancelled') delete job.error
    if (extra.result) {
      job.outputPath = extra.result.outputPath
      job.title = extra.result.title
    }
    this.store.save(job)
    this.emitJobs()
    if (prev === state) return
    if (state === 'completed' && extra.result) this.onCompleted(job, extra.result)
    if (state === 'failed') this.onFailed(job)
  }

  private onCompleted(job: JobRecord, result: JobResult): void {
    const item = this.deps.library.add({
      title: result.title,
      path: result.outputPath,
      source: job.source,
      format: result.format,
      kind: result.mediaKind,
      sizeBytes: result.sizeBytes,
      sourceId: result.sourceId
    })
    const entry =
      job.kind === 'download'
        ? this.deps.history.record({ type: 'download', title: result.title, format: job.format, libraryItemId: item.id })
        : this.deps.history.record({ type: 'conversion', title: result.title, preset: job.preset ?? 'mp3_320', libraryItemId: item.id })
    this.deps.emit.library()
    if (entry) this.deps.emit.history()
    if (result.thumbnailUrl) {
      void this.deps.thumbnails.cache(result.thumbnailUrl).then((thumbId) => {
        if (!thumbId) return
        this.deps.library.setThumbnail(item.id, thumbId)
        if (entry) this.deps.history.setThumbnail(entry.id, thumbId)
        this.deps.emit.library()
        if (entry) this.deps.emit.history()
      })
    }
  }

  private onFailed(job: JobRecord): void {
    const error = job.error ?? appError('unknown')
    const entry = this.deps.history.record({ type: 'failure', title: job.title, jobKind: job.kind, error, retry: job.request })
    if (entry) this.deps.emit.history()
  }
}
