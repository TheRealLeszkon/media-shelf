import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute } from 'node:path'
import type {
  AddDownloadsResult,
  AppError,
  ArchiveItemInfo,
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
import { removeWorkFiles } from '../files/naming'
import { isValidPlaylistId } from '../links/link-service'
import { archiveFileUrl, archiveItemUrl, playlistUrl, watchUrl } from '../links/parse'
import type { SettingsStore } from '../settings/settings-store'
import { throttle } from '../ipc/throttle'
import { JobStore } from './job-store'
import { ACTIVE_STATES, emptyProgress, FINISHED_STATES, isDeferred, isNetworkJob, type JobInput, type JobOptions, type JobRecord, type JobResult, type MainToRunner, type RunnerToMain } from './protocol'
import type { Db } from '../db/database'

// Main-process side of the queue (tasks 7.1-7.3, 8.9, 9.3, 11.1): validates requests, persists jobs, talks to
// the runner, and turns completions into Library and History entries.

const PRESETS: readonly ConversionPreset[] = ['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio']
const FORMATS: readonly MediaFormat[] = ['mp3', 'mp4']
export const JOBS_CHANGED_THROTTLE_MS = 250
/** jobs:changed / jobs:list carry every unfinished job plus at most this many of the most recent finished ones. */
export const MAX_FINISHED_IN_LIST = 200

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
  /** Lists a playlist's videos (yt-dlp, no YouTube API). */
  resolvePlaylist: (playlistId: string) => Promise<Result<PlaylistEntry[], 'offline' | 'video_unavailable' | 'unknown'>>
  /** Internet Archive item metadata with the files preselected for `format`. */
  archiveInfo: (archiveId: string, format: MediaFormat) => Promise<Result<ArchiveItemInfo, 'offline' | 'not_found' | 'unknown'>>
  /** Updates yt-dlp for an outdated-extractor retry; resolves true if a newer version was installed. */
  updateYtDlp: () => Promise<boolean>
  /** Removes a job's ms-<id>.* work files (cancel before the runner is attached). */
  removeWorkFiles?: (dir: string, jobId: string) => Promise<unknown>
  emit: {
    jobs: (jobs: Job[]) => void
    library: () => void
    history: () => void
  }
  now?: () => number
  throttleMs?: number
}

interface PlannedJob {
  key: string
  title: string
  input: JobInput
  /** Request that re-creates exactly this job (History retry). */
  request: DownloadRequest
}

type Plan =
  | { items: PlannedJob[] }
  /** Can't be listed right now (offline): queue a deferred job that expands once online. */
  | { defer: { key: string; title: string } }
  | { error: AppError }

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
  private readonly expanding = new Set<string>()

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

  /**
   * Jobs for the renderer (jobs:list and jobs:changed), in queue order: every unfinished job plus the
   * MAX_FINISHED_IN_LIST most recently finished ones, so the payload doesn't grow forever.
   */
  list(): Job[] {
    const all = [...this.jobs.values()]
    const finished = all.filter((j) => FINISHED_STATES.includes(j.state))
    let keep: Set<JobRecord> | null = null
    if (finished.length > MAX_FINISHED_IN_LIST) {
      finished.sort((a, b) => b.updatedAt - a.updatedAt || b.seq - a.seq)
      keep = new Set(finished.slice(0, MAX_FINISHED_IN_LIST))
    }
    return all
      .filter((j) => !keep || !FINISHED_STATES.includes(j.state) || keep.has(j))
      .sort((a, b) => a.seq - b.seq)
      .map(toJob)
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
    const active = this.store.all().filter((j) => ACTIVE_STATES.includes(j.state) && !isDeferred(j))
    post({ t: 'init', jobs: active, connectivity: this.deps.connectivity(), ...init })
    this.expandDeferred()
  }

  detachRunner(): void {
    this.post = null
    this.ytDlpActive = 0
  }

  setConnectivity(state: Connectivity): void {
    this.post?.({ t: 'connectivity', state })
    if (state === 'online') this.expandDeferred()
  }

  // ----- requests from the renderer -----

  /**
   * Queues downloads. Only the Paste tab's "Add" remembers the chosen format (the renderer saves it through
   * settings:update); History retry and Search downloads come through here too and must not change it.
   */
  async addDownloads(requests: DownloadRequest[]): Promise<AddDownloadsResult> {
    const added: Job[] = []
    const duplicates: string[] = []
    if (!Array.isArray(requests)) return { added, duplicates }
    const settings = this.deps.settings.get()
    const options: JobOptions = { destFolder: settings.downloadFolder, mp3Bitrate: settings.mp3Bitrate, mp4MaxHeight: settings.mp4MaxHeight }

    for (const req of requests) {
      if (!req || !req.link || !FORMATS.includes(req.format)) continue
      const plan = await this.plan(req)
      if ('error' in plan) continue // malformed link or nothing to download
      const activeKeys = this.activeKeys()
      const batch: JobRecord[] = []
      let anyDup = false
      const items: PlannedJob[] = 'defer' in plan ? [] : plan.items
      if ('defer' in plan) {
        const key = `${plan.defer.key}|${req.format}`
        if (activeKeys.has(key)) anyDup = true
        else batch.push(this.build({ kind: 'download', source: req.link.kind.startsWith('archive') ? 'archive' : 'youtube', title: plan.defer.title, format: req.format, input: { type: 'deferred', request: req }, options, request: { download: req }, dedupeKey: key, state: 'waiting_for_connection' }))
      }
      for (const p of items) {
        const key = `${p.key}|${req.format}`
        if (activeKeys.has(key)) {
          anyDup = true
          continue
        }
        activeKeys.add(key)
        batch.push(this.build({ kind: 'download', source: p.input.type === 'archive' ? 'archive' : 'youtube', title: p.title, format: req.format, input: p.input, options, request: { download: p.request }, dedupeKey: key }))
      }
      this.commit(batch)
      added.push(...batch.map(toJob))
      if (anyDup && batch.length === 0) duplicates.push(req.link.input)
    }
    return { added, duplicates }
  }

  addConversions(requests: ConversionRequest[]): Job[] {
    if (!Array.isArray(requests)) return []
    const settings = this.deps.settings.get()
    const batch: JobRecord[] = []
    for (const req of requests) {
      if (!req || typeof req.inputPath !== 'string' || !isAbsolute(req.inputPath) || !PRESETS.includes(req.preset)) continue
      const output = req.output === 'next_to_original' ? 'next_to_original' : 'download_folder'
      batch.push(
        this.build({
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
      )
    }
    this.commit(batch)
    return batch.map(toJob)
  }

  cancel(id: string): void {
    const job = this.jobs.get(String(id))
    if (!job || FINISHED_STATES.includes(job.state)) return
    if (this.post && !isDeferred(job)) {
      this.post({ t: 'cancel', id: job.id })
      return
    }
    // No runner owns this job (not attached yet, or a deferred job): finish it here and remove partial files.
    this.applyState(job.id, 'cancelled', { error: appError('cancelled') })
    if (!isDeferred(job)) void (this.deps.removeWorkFiles ?? removeWorkFiles)(job.options.destFolder, job.id).catch(() => undefined)
  }

  retry(id: string): Result<Job, 'not_found'> {
    const job = this.jobs.get(String(id))
    if (!job) return { ok: false, error: appError('not_found') }
    if (job.state !== 'failed' && job.state !== 'cancelled') return { ok: true, value: toJob(job) }
    // Same link and format already waiting or running (e.g. re-added from Paste): don't queue it twice.
    if (job.dedupeKey) {
      const twin = [...this.jobs.values()].find((j) => j.id !== job.id && j.dedupeKey === job.dedupeKey && ACTIVE_STATES.includes(j.state))
      if (twin) return { ok: true, value: toJob(twin) }
    }
    const deferred = isDeferred(job)
    job.state = deferred || (isNetworkJob(job) && this.deps.connectivity() === 'offline') ? 'waiting_for_connection' : 'waiting'
    job.progress = emptyProgress()
    delete job.error
    delete job.outputPath
    job.updatedAt = this.now()
    this.store.save(job)
    const queued = toJob(job)
    if (deferred) this.expandDeferred()
    else this.post?.({ t: 'add', job })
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

  private activeKeys(): Set<string> {
    const keys = new Set<string>()
    for (const j of this.jobs.values()) if (j.dedupeKey && ACTIVE_STATES.includes(j.state)) keys.add(j.dedupeKey)
    return keys
  }

  private build(p: {
    kind: Job['kind']
    source: Job['source']
    title: string
    format: MediaFormat
    preset?: ConversionPreset
    input: JobInput
    options: JobRecord['options']
    request: JobRecord['request']
    dedupeKey: string | null
    state?: JobState
  }): JobRecord {
    const now = this.now()
    return {
      id: randomUUID(),
      seq: 0, // assigned in commit()
      kind: p.kind,
      source: p.source,
      state: p.state ?? (p.kind === 'download' && this.deps.connectivity() === 'offline' ? 'waiting_for_connection' : 'waiting'),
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
  }

  /** Persists new jobs in one transaction (sequence numbers allocated once), then hands them to the runner. */
  private commit(records: JobRecord[]): void {
    if (records.length === 0) return
    let seq = this.store.nextSeq()
    for (const r of records) r.seq = seq++
    this.store.insertMany(records)
    for (const r of records) {
      this.jobs.set(r.id, r)
      if (!isDeferred(r)) this.post?.({ t: 'add', job: r })
    }
    this.emitJobs()
  }

  /** Expands deferred playlist / Internet Archive jobs once online (spec job-queue: Adding links while offline). */
  private expandDeferred(): void {
    if (this.deps.connectivity() === 'offline') return
    for (const job of [...this.jobs.values()]) {
      if (isDeferred(job) && ACTIVE_STATES.includes(job.state) && !this.expanding.has(job.id)) void this.expandOne(job)
    }
  }

  private async expandOne(job: JobRecord): Promise<void> {
    if (job.input.type !== 'deferred') return
    this.expanding.add(job.id)
    try {
      const request = job.input.request
      const plan = await this.plan(request)
      if (this.jobs.get(job.id) !== job || !ACTIVE_STATES.includes(job.state)) return // cancelled or cleared meanwhile
      if ('defer' in plan) return // still can't list it: keep waiting for connection
      if ('error' in plan) {
        this.applyState(job.id, 'failed', { error: plan.error })
        return
      }
      const activeKeys = this.activeKeys()
      const batch: JobRecord[] = []
      for (const p of plan.items) {
        const key = `${p.key}|${job.format}`
        if (activeKeys.has(key)) continue
        activeKeys.add(key)
        batch.push(this.build({ kind: 'download', source: p.input.type === 'archive' ? 'archive' : 'youtube', title: p.title, format: job.format, input: p.input, options: job.options, request: { download: p.request }, dedupeKey: key }))
      }
      // The deferred placeholder is replaced by the expanded jobs (settings captured when it was added).
      this.store.delete(job.id)
      this.jobs.delete(job.id)
      this.post?.({ t: 'remove', ids: [job.id] })
      this.commit(batch)
      this.emitJobs()
    } finally {
      this.expanding.delete(job.id)
    }
  }

  /** Expands one request into concrete download inputs. Paste never uses the YouTube API (yt-dlp lists playlists). */
  private async plan(req: DownloadRequest): Promise<Plan> {
    const l = req.link
    const hint = typeof req.titleHint === 'string' && req.titleHint.trim() ? req.titleHint.trim() : null
    const single = (request: DownloadRequest, videoId: string, title?: string): PlannedJob => ({
      key: watchUrl(videoId),
      title: title ?? hint ?? `YouTube video ${videoId}`,
      input: { type: 'youtube', url: watchUrl(videoId), videoId },
      request
    })
    // One video out of a playlist: its own retry request is just that video.
    const fromPlaylist = (videoId: string, title: string): PlannedJob =>
      single({ link: { input: watchUrl(videoId), kind: 'youtube_video', url: watchUrl(videoId), videoId }, format: req.format, titleHint: title }, videoId, title)
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id)
    const validArchive = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id)
    const nothing: Plan = { error: appError('unsupported_link') }
    const offline = () => this.deps.connectivity() === 'offline'

    switch (l.kind) {
      case 'youtube_video':
        return validId(l.videoId) ? { items: [single(req, l.videoId)] } : nothing
      case 'youtube_video_in_playlist':
      case 'youtube_playlist': {
        const wantAll = l.kind === 'youtube_playlist' ? req.playlistChoice !== 'video' : req.playlistChoice === 'all'
        const justVideo: Plan = validId(l.videoId) ? { items: [single(req, l.videoId)] } : nothing
        if (!wantAll) return justVideo
        if (!isValidPlaylistId(l.playlistId)) return justVideo
        const defer: Plan = { defer: { key: `${playlistUrl(l.playlistId)}#all`, title: `YouTube playlist ${l.playlistId} (all videos)` } }
        if (offline()) return defer
        const r = await this.deps.resolvePlaylist(l.playlistId).catch(() => ({ ok: false, error: appError('unknown') }) as const)
        if (!r.ok) {
          if (r.error.code === 'offline') return defer
          return 'items' in justVideo ? justVideo : { error: r.error }
        }
        const entries = r.value.filter((e) => validId(e.videoId))
        if (entries.length === 0) return 'items' in justVideo ? justVideo : { error: appError('video_unavailable', 'This playlist has no videos that can be downloaded.') }
        return { items: entries.map((e) => fromPlaylist(e.videoId, e.title)) }
      }
      case 'archive_file':
        if (!validArchive(l.archiveId) || typeof l.archiveFile !== 'string') return nothing
        return { items: [{ key: archiveFileUrl(l.archiveId, l.archiveFile), title: hint ?? basename(l.archiveFile), input: { type: 'archive', archiveId: l.archiveId, file: l.archiveFile }, request: req }] }
      case 'archive_item': {
        if (!validArchive(l.archiveId)) return nothing
        const id = l.archiveId
        const perFile = (f: string): PlannedJob => ({
          key: archiveFileUrl(id, f),
          title: basename(f),
          input: { type: 'archive', archiveId: id, file: f },
          request: { link: l, format: req.format, archiveFiles: [f] }
        })
        const chosen = Array.isArray(req.archiveFiles) ? req.archiveFiles.filter((f): f is string => typeof f === 'string' && f.length > 0) : []
        if (chosen.length === 1) return { items: [{ ...perFile(chosen[0]!), request: req }] }
        if (chosen.length > 1) return { items: chosen.map(perFile) }
        // No files chosen (added offline, without the file picker): download the files the app preselects.
        const defer: Plan = { defer: { key: archiveItemUrl(id), title: hint ?? `Internet Archive item “${id}”` } }
        if (offline()) return defer
        const info = await this.deps.archiveInfo(id, req.format).catch(() => ({ ok: false, error: appError('unknown') }) as const)
        if (!info.ok) return info.error.code === 'offline' ? defer : { error: info.error }
        const files = info.value.files.filter((f) => f.preselected).map((f) => f.name)
        if (files.length === 0) return { error: appError('not_found', 'This Internet Archive item has no audio or video files.') }
        return { items: files.map(perFile) }
      }
      default:
        return nothing
    }
  }

  private applyState(id: string, state: JobState, extra: { error?: AppError; result?: JobResult }): void {
    const job = this.jobs.get(id)
    if (!job) return
    const prev = job.state
    // The runner echoes the queued state of every job it is handed; nothing to persist when nothing changed.
    if (prev === state && !extra.error && !extra.result && state !== 'running') return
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
    // job.request is this job's own request (one video / one file), so History retry re-queues only this job.
    const error = job.error ?? appError('unknown')
    const entry = this.deps.history.record({ type: 'failure', title: job.title, jobKind: job.kind, error, retry: job.request })
    if (entry) this.deps.emit.history()
  }
}
