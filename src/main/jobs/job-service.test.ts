import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArchiveItemInfo, Connectivity, DownloadRequest, Job, MediaFormat, Result } from '@shared/types'
import { openDatabase, type Db } from '../db/database'
import { AppFailure, appError } from '../errors'
import { HistoryStore } from '../history/history-store'
import { RunnerHost } from '../job-runner/host'
import { LibraryStore } from '../library/library-store'
import { parseLinks } from '../links/parse'
import { SettingsStore } from '../settings/settings-store'
import { fakeEncryptor } from '../settings/settings-store.test'
import { JobService, type JobServiceDeps, type PlaylistEntry } from './job-service'
import type { JobRecord, MainToRunner } from './protocol'
import { ControlledExecutor, statesOf, tick } from './test-helpers'

const V1 = 'aaaaaaaaaaa'
const V2 = 'bbbbbbbbbbb'
const V3 = 'ccccccccccc'
const yt = (id: string, format: 'mp3' | 'mp4' = 'mp3', extra: Partial<DownloadRequest> = {}): DownloadRequest => ({
  link: { input: `https://youtu.be/${id}`, kind: 'youtube_video', url: `https://www.youtube.com/watch?v=${id}`, videoId: id },
  format,
  ...extra
})

const TOOLS = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', deno: 'deno', ytDlp: 'yt-dlp', ytDlpBundled: 'yt-dlp' }

class Harness {
  db: Db
  settings: SettingsStore
  library: LibraryStore
  history: HistoryStore
  exec = new ControlledExecutor()
  cleanup = vi.fn(async (_job: JobRecord) => undefined)
  connectivity: Connectivity = 'online'
  service!: JobService
  host!: RunnerHost
  emitted = { jobs: [] as Job[][], library: 0, history: 0, settings: 0 }
  playlist = vi.fn(async (_id: string): Promise<Result<PlaylistEntry[], 'offline' | 'video_unavailable' | 'unknown'>> =>
    this.connectivity === 'offline'
      ? { ok: false, error: appError('offline') }
      : {
          ok: true,
          value: [
            { videoId: V1, title: 'One' },
            { videoId: V2, title: 'Two' },
            { videoId: V3, title: 'Three' }
          ]
        }
  )
  archive = vi.fn(async (archiveId: string, _format: MediaFormat): Promise<Result<ArchiveItemInfo, 'offline' | 'not_found' | 'unknown'>> =>
    this.connectivity === 'offline'
      ? { ok: false, error: appError('offline') }
      : {
          ok: true,
          value: {
            archiveId,
            title: 'Album',
            needsConversion: false,
            files: [
              { name: '01.mp3', format: 'VBR MP3', sizeBytes: 1, kind: 'audio', preselected: true },
              { name: '02.mp3', format: 'VBR MP3', sizeBytes: 1, kind: 'audio', preselected: true },
              { name: '01.flac', format: 'Flac', sizeBytes: 9, kind: 'audio', preselected: false }
            ]
          }
        }
  )
  updateYtDlp = vi.fn(async () => true)
  thumbnails = { cache: vi.fn(async (url: string | null | undefined) => (url ? 'thumb-1' : null)) }

  constructor(db?: Db) {
    this.db = db ?? openDatabase(':memory:')
    this.settings = new SettingsStore(this.db, { defaultDownloadFolder: '/Downloads', encryptor: fakeEncryptor })
    this.library = new LibraryStore(this.db)
    this.history = new HistoryStore(this.db, () => this.settings.get().historyPaused)
    this.start()
  }

  deps(): JobServiceDeps {
    return {
      db: this.db,
      settings: this.settings,
      library: this.library,
      history: this.history,
      thumbnails: this.thumbnails,
      connectivity: () => this.connectivity,
      resolvePlaylist: this.playlist,
      archiveInfo: this.archive,
      updateYtDlp: this.updateYtDlp,
      emit: {
        jobs: (j) => this.emitted.jobs.push(j),
        library: () => this.emitted.library++,
        history: () => this.emitted.history++
      },
      throttleMs: 0
    }
  }

  /** Starts (or restarts) main + runner on the same database. */
  start(): void {
    this.service = new JobService(this.deps())
    this.startRunner()
  }

  startRunner(): void {
    this.exec = new ControlledExecutor()
    this.host = new RunnerHost({ send: (m) => this.service.handleRunnerMessage(m), executor: this.exec.executor, cleanup: this.cleanup })
    const post = (m: MainToRunner) => this.host.handle(m)
    this.service.attachRunner(post, { tools: TOOLS, platform: 'darwin', cacheDir: '/cache' })
  }

  setConnectivity(c: Connectivity): void {
    this.connectivity = c
    this.service.setConnectivity(c)
  }

  states(): Record<string, string> {
    return statesOf(this.service.list().map((j) => ({ id: j.title, state: j.state })))
  }
}

let h: Harness
beforeEach(() => {
  h = new Harness()
})

describe('JobService + runner', () => {
  it('lists downloads and conversions together in the order added (spec: Mixed jobs)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'Song A' }), yt(V2, 'mp4', { titleHint: 'Clip B' })])
    h.service.addConversions([{ inputPath: '/Videos/trip.mov', preset: 'mp4_compatible', output: 'download_folder' }])
    await tick()
    const list = h.service.list()
    expect(list.map((j) => [j.title, j.kind, j.format])).toEqual([
      ['Song A', 'download', 'mp3'],
      ['Clip B', 'download', 'mp4'],
      ['trip', 'conversion', 'mp4']
    ])
    expect(list.map((j) => j.state)).toEqual(['running', 'running', 'waiting'])
  })

  it('queues recognised pasted links and reports the rest (spec: Mixed input)', async () => {
    const parsed = parseLinks(`https://youtu.be/${V1}\nhttps://archive.org/details/album01\nhello`)
    const r = await h.service.addDownloads(parsed.recognised.map((link) => ({ link, format: 'mp3' as const })))
    // The archive item (no file picker answer) becomes one job per preselected file.
    expect(r.added.map((j) => [j.source, j.title])).toEqual([['youtube', `YouTube video ${V1}`], ['archive', '01.mp3'], ['archive', '02.mp3']])
    expect(parsed.unrecognised).toEqual(['hello'])
  })

  it('skips a link already waiting or running in the same format (spec: Duplicate link already queued)', async () => {
    await h.service.addDownloads([yt(V1)])
    const again = await h.service.addDownloads([yt(V1), yt(V1, 'mp4')])
    expect(again.duplicates).toEqual([`https://youtu.be/${V1}`])
    expect(again.added.map((j) => j.format)).toEqual(['mp4'])
    expect(h.service.list()).toHaveLength(2)
  })

  it('allows a link again once its earlier job has finished', async () => {
    await h.service.addDownloads([yt(V1)])
    await tick()
    h.exec.complete(h.exec.running()[0]!)
    await tick()
    expect((await h.service.addDownloads([yt(V1)])).added).toHaveLength(1)
  })

  it('expands playlists with yt-dlp (no YouTube API) only when asked for all videos', async () => {
    const inPlaylist: DownloadRequest = {
      link: { input: 'x', kind: 'youtube_video_in_playlist', url: `https://www.youtube.com/watch?v=${V1}`, videoId: V1, playlistId: 'PL1' },
      format: 'mp3'
    }
    const one = await h.service.addDownloads([{ ...inPlaylist, playlistChoice: 'video' }])
    expect(one.added).toHaveLength(1)
    expect(h.playlist).not.toHaveBeenCalled()
    const all = await h.service.addDownloads([{ ...inPlaylist, playlistChoice: 'all' }])
    expect(h.playlist).toHaveBeenCalledWith('PL1')
    expect(all.added.map((j) => j.title)).toEqual(['Two', 'Three']) // V1 is already queued
    expect(all.duplicates).toEqual([])
  })

  it('creates one job per chosen Internet Archive file', async () => {
    const r = await h.service.addDownloads([
      { link: { input: 'x', kind: 'archive_item', url: 'https://archive.org/details/album01', archiveId: 'album01' }, format: 'mp3', archiveFiles: ['01.mp3', '02.mp3'] }
    ])
    expect(r.added.map((j) => j.title)).toEqual(['01.mp3', '02.mp3'])
  })

  it('does not rewrite the remembered format: only Paste "Add" remembers it, via settings:update (spec: Remembered format)', async () => {
    // History retry and Search downloads use addDownloads too.
    await h.service.addDownloads([yt(V1, 'mp4')])
    expect(h.settings.get().defaultFormat).toBe('mp3')
  })

  it('queues downloads as waiting for connection while offline and starts them once online (spec: Adding links while offline)', async () => {
    h.setConnectivity('offline')
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'A' }), yt(V2, 'mp3', { titleHint: 'B' })])
    h.service.addConversions([{ inputPath: '/v/c.mov', preset: 'mp3_320', output: 'download_folder' }])
    await tick()
    expect(h.states()).toEqual({ A: 'waiting_for_connection', B: 'waiting_for_connection', c: 'running' })
    h.setConnectivity('online')
    await tick()
    expect(h.states()).toEqual({ A: 'running', B: 'waiting', c: 'running' })
  })

  it('pauses a running download when the connection drops and resumes it automatically (spec: Connection drops during a download)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'A' })])
    await tick()
    h.exec.ctx(h.exec.running()[0]!).progress({ percent: 60, speedBps: 1, etaSec: 1 })
    h.setConnectivity('offline')
    await tick()
    expect(h.states()).toEqual({ A: 'paused' })
    expect(h.service.list()[0]!.progress.percent).toBe(60)
    h.setConnectivity('online')
    await tick()
    expect(h.states()).toEqual({ A: 'running' })
    expect(h.exec.started).toHaveLength(2)
  })

  it('adds completed downloads to the Library with a cached thumbnail and records History (spec: Download completes / Download recorded)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'Song A' })])
    await tick()
    const id = h.exec.running()[0]!
    h.exec.complete(id, { outputPath: '/Downloads/Song A.mp3', title: 'Song A', format: 'mp3', mediaKind: 'audio', sizeBytes: 4321, sourceId: V1, thumbnailUrl: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg' })
    await tick()
    await tick()
    const lib = h.library.query()
    expect(lib.items).toHaveLength(1)
    expect(lib.items[0]).toMatchObject({ title: 'Song A', path: '/Downloads/Song A.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4321, sourceId: V1, thumbnailId: 'thumb-1' })
    const hist = h.history.query()
    expect(hist.items[0]).toMatchObject({ thumbnailId: 'thumb-1', payload: { type: 'download', title: 'Song A', format: 'mp3', libraryItemId: lib.items[0]!.id } })
    expect(h.service.list()[0]).toMatchObject({ state: 'completed', outputPath: '/Downloads/Song A.mp3', progress: { percent: 100 } })
    expect(h.emitted.library).toBeGreaterThanOrEqual(1)
    expect(h.emitted.history).toBeGreaterThanOrEqual(1)
  })

  it('adds conversion outputs to the Library as Local file (spec: Conversion completes)', async () => {
    h.service.addConversions([{ inputPath: '/Videos/trip.mov', preset: 'mp4_compatible', output: 'next_to_original' }])
    await tick()
    const job = h.service.list()[0]!
    h.exec.complete(job.id, { outputPath: '/Videos/trip.mp4', title: 'trip', format: 'mp4', mediaKind: 'video', sourceId: null })
    await tick()
    expect(h.library.query().items[0]).toMatchObject({ source: 'local', path: '/Videos/trip.mp4', kind: 'video' })
    expect(h.history.query().items[0]!.payload).toMatchObject({ type: 'conversion', title: 'trip', preset: 'mp4_compatible' })
    expect(h.thumbnails.cache).not.toHaveBeenCalled()
  })

  it('records failures with enough detail to retry, and nothing while history is paused', async () => {
    await h.service.addDownloads([yt(V1, 'mp4', { titleHint: 'Private' })])
    await tick()
    h.exec.fail(h.exec.running()[0]!, AppFailure.of('video_unavailable'))
    await tick()
    const entry = h.history.query({ type: 'failure' }).items[0]!
    expect(entry.payload).toMatchObject({ type: 'failure', title: 'Private', jobKind: 'download', error: { code: 'video_unavailable', message: 'This video isn’t available for download.' }, retry: { download: yt(V1, 'mp4', { titleHint: 'Private' }) } })
    expect(h.service.list()[0]!.error?.code).toBe('video_unavailable')

    h.settings.update({ historyPaused: true })
    await h.service.addDownloads([yt(V2, 'mp3', { titleHint: 'Quiet' })])
    await tick()
    h.exec.complete(h.exec.running()[0]!)
    await tick()
    expect(h.history.query().total).toBe(1)
    expect(h.library.query().total).toBe(1) // Library still records the file
  })

  it('cancels a running download and removes its partial files (spec: Cancel a running download)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'A' })])
    await tick()
    const id = h.service.list()[0]!.id
    h.exec.ctx(id).progress({ percent: 40, speedBps: 1, etaSec: 1 })
    h.service.cancel(id)
    await tick()
    expect(h.service.list()[0]!.state).toBe('cancelled')
    expect(h.cleanup).toHaveBeenCalledWith(expect.objectContaining({ id, options: expect.objectContaining({ destFolder: '/Downloads' }) }))
    expect(h.history.query().total).toBe(0) // cancellations are not failures
  })

  it('retries a failed job with the same link, format and settings (spec: Retry after failure)', async () => {
    await h.service.addDownloads([yt(V1, 'mp4', { titleHint: 'A' })])
    await tick()
    const id = h.service.list()[0]!.id
    h.exec.fail(id)
    await tick()
    h.settings.update({ mp4MaxHeight: 480 })
    const r = h.service.retry(id)
    expect(r.ok && r.value.state).toBe('waiting')
    await tick()
    expect(h.exec.pending.get(id)!.job).toMatchObject({ format: 'mp4', input: { videoId: V1 }, options: { mp4MaxHeight: 1080 } })
    expect(h.service.retry('nope')).toMatchObject({ ok: false, error: { code: 'not_found' } })
  })

  it('clears finished jobs without touching History or Library (spec: Clearing finished jobs)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'Done' }), yt(V2, 'mp3', { titleHint: 'Bad' }), yt(V3, 'mp3', { titleHint: 'Waiting' })])
    await tick()
    const [a, b] = h.exec.running()
    h.exec.complete(a!)
    h.exec.fail(b!)
    await tick()
    h.service.clearFinished()
    expect(h.service.list().map((j) => j.title)).toEqual(['Waiting'])
    expect(h.history.query().total).toBe(2)
    expect(h.library.query().total).toBe(1)
  })

  it('survives quit and reopen: queue reloads from SQLite and the interrupted job restarts (spec: Quit with jobs waiting)', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'R' }), yt(V2, 'mp3', { titleHint: 'W1' }), yt(V3, 'mp3', { titleHint: 'W2' })])
    await tick()
    h.host.handle({ t: 'shutdown' })
    // "Reopen": new main-side service + new runner on the same database.
    const db = h.db
    const reopened = new JobService({ ...h.deps(), db })
    expect(reopened.list().map((j) => j.state)).toEqual(['waiting', 'waiting', 'waiting']) // before the runner attaches
    h = new Harness(db)
    await tick()
    expect(h.service.list().map((j) => j.title)).toEqual(['R', 'W1', 'W2'])
    expect(h.states()).toEqual({ R: 'running', W1: 'running', W2: 'waiting' })
  })

  it('restarts a crashed runner and reloads the queue from SQLite', async () => {
    await h.service.addDownloads([yt(V1, 'mp3', { titleHint: 'A' }), yt(V2, 'mp3', { titleHint: 'B' }), yt(V3, 'mp3', { titleHint: 'C' })])
    await tick()
    h.service.detachRunner() // crash
    h.startRunner()
    await tick()
    expect(h.exec.started.length).toBe(2)
    expect(h.states()).toEqual({ A: 'running', B: 'running', C: 'waiting' })
  })

  it('updates yt-dlp when the runner asks for an extraction-failure retry', async () => {
    const posted: MainToRunner[] = []
    h.service.attachRunner((m) => posted.push(m), { tools: TOOLS, platform: 'darwin', cacheDir: '/c' })
    h.service.handleRunnerMessage({ t: 'requestUpdate', reqId: 7 })
    await tick()
    expect(h.updateYtDlp).toHaveBeenCalled()
    expect(posted.at(-1)).toEqual({ t: 'updateResult', reqId: 7, updated: true })
    h.service.handleRunnerMessage({ t: 'ytdlpActive', count: 1 })
    expect(h.service.ytDlpIdle).toBe(false)
  })

  it('counts running jobs for the quit confirmation', async () => {
    expect(h.service.runningCount()).toBe(0)
    await h.service.addDownloads([yt(V1)])
    await tick()
    expect(h.service.runningCount()).toBe(1)
  })

  it('ignores malformed renderer input', async () => {
    expect(await h.service.addDownloads('nope' as never)).toEqual({ added: [], duplicates: [] })
    expect((await h.service.addDownloads([{ link: { kind: 'youtube_video', videoId: '../../etc' }, format: 'mp3' } as never])).added).toEqual([])
    expect(h.service.addConversions([{ inputPath: 'relative.mov', preset: 'mp3_320', output: 'download_folder' }, { inputPath: '/a.mov', preset: 'bogus', output: 'x' } as never])).toEqual([])
  })
})

describe('per-job retry requests (History retry re-queues one job, not the batch)', () => {
  it('stores a single-video request on each job expanded from a playlist', async () => {
    const all: DownloadRequest = { link: { input: 'https://www.youtube.com/playlist?list=PL1', kind: 'youtube_playlist', url: 'https://www.youtube.com/playlist?list=PL1', playlistId: 'PL1' }, format: 'mp3', playlistChoice: 'all' }
    await h.service.addDownloads([all])
    await tick()
    const two = h.service.list().find((j) => j.title === 'Two')!
    h.exec.fail(two.id, AppFailure.of('video_unavailable'))
    await tick()
    const entry = h.history.query({ type: 'failure' }).items[0]!
    const retry = entry.payload.type === 'failure' && 'download' in entry.payload.retry ? entry.payload.retry.download : null
    expect(retry).toMatchObject({ link: { kind: 'youtube_video', videoId: V2 }, format: 'mp3' })
    expect(retry!.playlistChoice).toBeUndefined()
    // Clearing and retrying from History queues only that one video.
    h.service.clearFinished()
    const before = h.service.list().length
    const again = await h.service.addDownloads([retry!])
    expect(again.added.map((j) => j.title)).toEqual(['Two'])
    expect(h.service.list()).toHaveLength(before + 1)
  })

  it('stores a single-file request on each Internet Archive file job', async () => {
    const item = { input: 'x', kind: 'archive_item' as const, url: 'https://archive.org/details/album01', archiveId: 'album01' }
    await h.service.addDownloads([{ link: item, format: 'mp3', archiveFiles: ['01.mp3', '02.mp3', '03.mp3'] }])
    await tick()
    const second = h.service.list().find((j) => j.title === '02.mp3')!
    h.exec.fail(second.id, AppFailure.of('not_found'))
    await tick()
    const entry = h.history.query({ type: 'failure' }).items[0]!
    expect(entry.payload).toMatchObject({ retry: { download: { link: item, archiveFiles: ['02.mp3'] } } })
  })
})

describe('deferred playlist / Internet Archive jobs (offline paste)', () => {
  const playlist: DownloadRequest = { link: { input: 'https://www.youtube.com/playlist?list=PL1', kind: 'youtube_playlist', url: 'https://www.youtube.com/playlist?list=PL1', playlistId: 'PL1' }, format: 'mp3', playlistChoice: 'all' }
  const album: DownloadRequest = { link: { input: 'https://archive.org/details/album01', kind: 'archive_item', url: 'https://archive.org/details/album01', archiveId: 'album01' }, format: 'mp3' }

  it('queues a bare playlist URL offline as one job waiting for connection, then expands it per video once online', async () => {
    h.setConnectivity('offline')
    const r = await h.service.addDownloads([playlist])
    expect(r.added).toHaveLength(1)
    expect(r.added[0]).toMatchObject({ state: 'waiting_for_connection', source: 'youtube' })
    expect(h.playlist).not.toHaveBeenCalled()
    await tick()
    expect(h.exec.started).toEqual([]) // never handed to the runner
    h.setConnectivity('online')
    await tick()
    await tick()
    expect(h.service.list().map((j) => j.title)).toEqual(['One', 'Two', 'Three'])
    expect(h.exec.running()).toHaveLength(2)
  })

  it('defers "all" for a watch-in-playlist link offline instead of silently queueing only the linked video', async () => {
    h.setConnectivity('offline')
    const r = await h.service.addDownloads([{ link: { input: 'x', kind: 'youtube_video_in_playlist', url: `https://www.youtube.com/watch?v=${V1}`, videoId: V1, playlistId: 'PL1' }, format: 'mp3', playlistChoice: 'all' }])
    expect(r.added).toHaveLength(1)
    h.setConnectivity('online')
    await tick()
    await tick()
    expect(h.service.list().map((j) => j.title)).toEqual(['One', 'Two', 'Three'])
  })

  it('defers an archive item added offline and expands it into every preselected file once online', async () => {
    h.setConnectivity('offline')
    const r = await h.service.addDownloads([album])
    expect(r.added).toHaveLength(1)
    expect(r.added[0]!.state).toBe('waiting_for_connection')
    expect(h.archive).not.toHaveBeenCalled()
    h.setConnectivity('online')
    await tick()
    await tick()
    expect(h.service.list().map((j) => [j.title, j.source])).toEqual([['01.mp3', 'archive'], ['02.mp3', 'archive']])
  })

  it('survives a restart while waiting and expands after reopening online', async () => {
    h.setConnectivity('offline')
    await h.service.addDownloads([playlist])
    h.connectivity = 'online'
    h.start()
    await tick()
    await tick()
    expect(h.service.list().map((j) => j.title)).toEqual(['One', 'Two', 'Three'])
  })

  it('defers when the listing itself reports offline, and fails the placeholder if the playlist is unavailable', async () => {
    h.playlist.mockResolvedValueOnce({ ok: false, error: appError('offline') })
    await h.service.addDownloads([playlist])
    expect(h.service.list().map((j) => j.state)).toEqual(['waiting_for_connection'])
    h.playlist.mockResolvedValueOnce({ ok: false, error: appError('video_unavailable', 'This playlist isn’t available.') })
    h.setConnectivity('online')
    await tick()
    await tick()
    expect(h.service.list()[0]).toMatchObject({ state: 'failed', error: { code: 'video_unavailable' } })
  })

  it('cancels a deferred job locally', async () => {
    h.setConnectivity('offline')
    const r = await h.service.addDownloads([playlist])
    h.service.cancel(r.added[0]!.id)
    expect(h.service.list()[0]!.state).toBe('cancelled')
    h.setConnectivity('online')
    await tick()
    expect(h.playlist).not.toHaveBeenCalled()
  })

  it('validates the playlist id before listing it', async () => {
    const bad = { ...playlist, link: { ...playlist.link, playlistId: '--list=evil x' } }
    const r = await h.service.addDownloads([bad])
    expect(r.added).toEqual([])
    expect(h.playlist).not.toHaveBeenCalled()
  })
})

describe('cancel, retry and list details', () => {
  it('removes ms-<id>.* partial files when cancelling before the runner is attached', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ms-cancel-'))
    try {
      h.settings.setDownloadFolder(dir)
      h.service.detachRunner()
      const { added } = await h.service.addDownloads([yt(V1)])
      const id = added[0]!.id
      writeFileSync(join(dir, `ms-${id}.dl.part`), 'partial')
      writeFileSync(join(dir, 'keep.mp3'), 'mine')
      h.service.cancel(id)
      expect(h.service.list()[0]!.state).toBe('cancelled')
      await vi.waitFor(() => expect(readdirSync(dir)).toEqual(['keep.mp3']))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('jobs:retry does not queue a job twice when the same link and format is already active', async () => {
    await h.service.addDownloads([yt(V1)])
    await tick()
    const first = h.service.list()[0]!
    h.exec.fail(first.id)
    await tick()
    const { added } = await h.service.addDownloads([yt(V1)]) // re-added from Paste meanwhile
    const r = h.service.retry(first.id)
    expect(r.ok && r.value.id).toBe(added[0]!.id)
    expect(h.service.list().find((j) => j.id === first.id)!.state).toBe('failed')
  })

  it('caps the renderer job list: all unfinished jobs plus the 200 most recent finished ones', async () => {
    h.service.detachRunner()
    const convs = h.service.addConversions(Array.from({ length: 250 }, (_, i) => ({ inputPath: `/v/${i}.mov`, preset: 'mp3_320' as const, output: 'download_folder' as const })))
    for (const c of convs) h.service.cancel(c.id)
    await h.service.addDownloads([yt(V1), yt(V2)])
    const list = h.service.list()
    expect(list).toHaveLength(202)
    expect(list.filter((j) => j.state === 'cancelled')).toHaveLength(200)
    expect(list.filter((j) => j.kind === 'download')).toHaveLength(2)
    expect(list.map((j) => j.title)).not.toContain('0') // the oldest finished ones are dropped
    expect(list.map((j) => j.title)).toContain('249')
    expect(h.emitted.jobs.at(-1)).toHaveLength(202)
  })
})

describe('large playlists', () => {
  it('inserts 500 playlist jobs in one transaction in under 50 ms', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ms-perf-'))
    try {
      const big = new Harness(openDatabase(join(dir, 'perf.db')))
      const ids = (prefix: string) => Array.from({ length: 500 }, (_, i) => ({ videoId: `${prefix}${String(i).padStart(10, '0')}`, title: `Video ${i}` }))
      const req: DownloadRequest = { link: { input: 'p', kind: 'youtube_playlist', url: 'https://www.youtube.com/playlist?list=PLbig', playlistId: 'PLbig' }, format: 'mp3', playlistChoice: 'all' }
      big.playlist.mockResolvedValueOnce({ ok: true, value: ids('w') })
      await big.service.addDownloads([req]) // warm-up: statements and JIT
      big.playlist.mockResolvedValueOnce({ ok: true, value: ids('v') })
      const t0 = performance.now()
      const r = await big.service.addDownloads([req])
      const ms = performance.now() - t0
      expect(r.added).toHaveLength(500)
      expect(ms).toBeLessThan(50)
      big.db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('jobs:changed throttling', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ms-throttle-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('emits at most ~4 job lists per second during progress floods', async () => {
    const harness = new Harness()
    const emits: number[] = []
    const service = new JobService({ ...harness.deps(), throttleMs: 250, emit: { ...harness.deps().emit, jobs: () => emits.push(Date.now()) } })
    service.attachRunner(() => undefined, { tools: TOOLS, platform: 'darwin', cacheDir: '/c' })
    await service.addDownloads([yt(V1)])
    const id = service.list()[0]!.id
    service.handleRunnerMessage({ t: 'state', id, state: 'running' })
    const start = Date.now()
    while (Date.now() - start < 1000) {
      service.handleRunnerMessage({ t: 'progress', id, progress: { percent: Math.random() * 100, speedBps: 1, etaSec: 1 } })
      await new Promise((r) => setTimeout(r, 5))
    }
    service.flush()
    expect(emits.length).toBeLessThanOrEqual(7)
    expect(emits.length).toBeGreaterThanOrEqual(4) // still at least once per second
  })
})
