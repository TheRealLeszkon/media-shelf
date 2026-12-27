import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INVOKE_CHANNELS, type InvokeArgs, type InvokeChannel, type InvokeResult } from '@shared/ipc'
import type { Connectivity, ParsedLink } from '@shared/types'
import type { NativeAdapters } from '../app/native'
import { StartupMetricsRecorder } from '../app/startup-metrics'
import { ConnectivityMonitor } from '../connectivity/monitor'
import { openDatabase } from '../db/database'
import type { MediaInfo } from '../ffmpeg/ffmpeg'
import { HistoryStore } from '../history/history-store'
import { JobService } from '../jobs/job-service'
import { LibraryActions } from '../library/library-actions'
import { LibraryStore } from '../library/library-store'
import { LinkService } from '../links/link-service'
import { SettingsService } from '../settings/settings-service'
import { SettingsStore } from '../settings/settings-store'
import { fakeEncryptor } from '../settings/settings-store.test'
import { ToolsService } from '../tools/tools-service'
import type { UpdateOutcome } from '../tools/ytdlp-updater'
import { SearchService, YouTubeClient } from '../youtube/search-client'
import { createHandlers } from './handlers'
import { EventSink } from './register'

const fixture = (p: string) => readFileSync(join(import.meta.dirname, '..', p), 'utf8')

class World {
  dir = mkdtempSync(join(tmpdir(), 'ms-handlers-'))
  db = openDatabase(':memory:')
  net: Connectivity = 'online'
  settingsStore = new SettingsStore(this.db, { defaultDownloadFolder: join(this.dir, 'Downloads'), encryptor: fakeEncryptor })
  library = new LibraryStore(this.db)
  history = new HistoryStore(this.db, () => this.settingsStore.get().historyPaused)
  events: Array<[string, unknown]> = []
  sink = new EventSink()
  apiCalls: string[] = []
  apiResponse: () => Response = () => Response.json(JSON.parse(fixture('youtube/__fixtures__/videos-list.json')))
  searchResponse: () => Response = () => Response.json(JSON.parse(fixture('youtube/__fixtures__/search-list.json')))
  monitor = new ConnectivityMonitor(async () => this.net === 'online')
  native = {
    openExternal: vi.fn(async (_url: string) => undefined),
    trashItem: vi.fn(async (path: string) => rmSync(path)),
    showItemInFolder: vi.fn((_path: string) => undefined),
    pickFolder: vi.fn(async (_default?: string): Promise<string | null> => null),
    pickFiles: vi.fn(async (_o: unknown): Promise<string[]> => [])
  } satisfies NativeAdapters
  updateOutcome: UpdateOutcome = { status: 'updated', version: '2027.01.05' }
  thumbnails = { cache: vi.fn(async (url: string | null | undefined) => (url ? 'thumb-x' : null)) }
  probeResults = new Map<string, MediaInfo | null>()
  playlistCalls: string[] = []
  handlers: ReturnType<typeof createHandlers>

  constructor() {
    mkdirSync(join(this.dir, 'Downloads'))
    this.sink.add({ send: (c, p) => this.events.push([c, p]), isDestroyed: () => false })
    const apiFetch = async (url: string) => {
      this.apiCalls.push(url)
      if (this.net === 'offline') throw new (await import('../net/errors')).OfflineError()
      return url.includes('/search?') ? this.searchResponse() : this.apiResponse()
    }
    const youtube = new YouTubeClient(apiFetch)
    const settings = new SettingsService(this.settingsStore, youtube, this.native, () => this.net, (s) => this.sink.emit('settings:changed', s))
    const updater = { check: vi.fn(async () => this.updateOutcome), updating: false }
    const tools = new ToolsService({
      settings: this.settingsStore,
      updater,
      connectivity: () => this.net,
      ytDlpVersion: async () => '2026.12.12',
      ffmpegVersion: async () => '9.1',
      changed: (i) => this.sink.emit('tools:changed', i),
      now: () => 1_000_000
    })
    const links = new LinkService({
      listPlaylist: async (url) => {
        this.playlistCalls.push(url)
        if (this.net === 'offline') return { ok: false, stderr: fixture('ytdlp/__fixtures__/dns-failure.stderr.txt') }
        return { ok: true, stdout: JSON.stringify({ title: 'Mix', entries: Array.from({ length: 24 }, (_, i) => ({ id: `vid${String(i).padStart(8, '0')}`, title: `T${i}` })) }) }
      },
      fetchFn: async (url) => {
        if (url.endsWith('/jazzalbum1958')) return Response.json(JSON.parse(fixture('archive/__fixtures__/album-mp3-flac.json')))
        return Response.json({})
      },
      connectivity: () => this.net,
      reportOffline: () => this.monitor.reportFailure()
    })
    const jobs = new JobService({
      db: this.db,
      settings: this.settingsStore,
      library: this.library,
      history: this.history,
      thumbnails: this.thumbnails,
      connectivity: () => this.net,
      resolvePlaylist: (id) => links.resolvePlaylist(id),
      archiveInfo: (archiveId, format) => links.archiveInfo({ input: archiveId, kind: 'archive_item', url: `https://archive.org/details/${archiveId}`, archiveId }, format),
      updateYtDlp: () => tools.updateForRetry(),
      emit: { jobs: (j) => this.sink.emit('jobs:changed', j), library: () => this.sink.emit('library:changed'), history: () => this.sink.emit('history:changed') },
      throttleMs: 0
    })
    const search = new SearchService({
      db: this.db,
      client: youtube,
      getApiKey: () => this.settingsStore.getApiKey(),
      getKeyStatus: () => this.settingsStore.get().apiKeyStatus,
      onKeyStatus: (s) => this.settingsStore.setApiKeyStatus(s),
      ensureOnline: async () => this.net === 'online'
    })
    const metrics = new StartupMetricsRecorder(this.db, Date.now() - 500)
    metrics.begin()
    this.handlers = createHandlers({
      platform: 'darwin',
      metrics,
      native: this.native,
      settingsStore: this.settingsStore,
      settings,
      tools,
      connectivity: this.monitor,
      search,
      links,
      jobs,
      library: this.library,
      libraryActions: new LibraryActions(this.library, this.native, () => this.sink.emit('library:changed')),
      history: this.history,
      thumbnails: this.thumbnails,
      probe: async (p) => this.probeResults.get(p) ?? null,
      events: this.sink
    })
    this.settings = settings
    this.tools = tools
  }
  settings: SettingsService
  tools: ToolsService

  call<C extends InvokeChannel>(c: C, ...args: InvokeArgs<C>): Promise<InvokeResult<C>> {
    return Promise.resolve((this.handlers[c] as (...a: unknown[]) => InvokeResult<C>)(...args))
  }

  emitted(channel: string): unknown[] {
    return this.events.filter(([c]) => c === channel).map(([, p]) => p)
  }

  file(name: string, content = 'data'): string {
    const p = join(this.dir, name)
    writeFileSync(p, content)
    return p
  }
}

let w: World
beforeEach(() => {
  w = new World()
})
afterEach(() => {
  w.monitor.stop()
  chmodSync(w.dir, 0o755)
  rmSync(w.dir, { recursive: true, force: true })
})

describe('handlers cover the contract', () => {
  it('implements every invoke channel', () => {
    expect(Object.keys(w.handlers).sort()).toEqual([...INVOKE_CHANNELS].sort())
  })
})

describe('app', () => {
  it('reports platform and startup metrics, marking input ready', async () => {
    expect(await w.call('app:getPlatform')).toBe('darwin')
    await w.call('app:markInputReady')
    const m = await w.call('app:getStartupMetrics')
    expect(m.inputReadyMs).toBeGreaterThanOrEqual(500)
  })

  it('opens only youtube.com, youtu.be and archive.org links', async () => {
    expect(await w.call('app:openExternal', 'https://youtu.be/dQw4w9WgXcQ')).toEqual({ ok: true, value: undefined })
    expect(w.native.openExternal).toHaveBeenCalledWith('https://youtu.be/dQw4w9WgXcQ')
    const refused = await w.call('app:openExternal', 'https://evil.example/')
    expect(refused.ok).toBe(false)
    expect(w.native.openExternal).toHaveBeenCalledTimes(1)
  })
})

describe('settings (app-settings spec)', () => {
  it('saves a valid key and makes search available (spec: Saving a key)', async () => {
    const r = await w.call('settings:setApiKey', '  AIzaValidKey  ')
    expect(r).toMatchObject({ ok: true, value: { apiKeyStatus: 'valid' } })
    expect(w.settingsStore.getApiKey()).toBe('AIzaValidKey')
    expect(w.apiCalls[0]).toContain('/videos?part=id') // one cheap 1-unit call
    expect((await w.call('search:query', 'lofi beats')).ok).toBe(true)
  })

  it('reports a key YouTube rejects and keeps search unavailable (spec: Invalid key)', async () => {
    w.apiResponse = () => Response.json(JSON.parse(fixture('youtube/__fixtures__/error-key-invalid.json')), { status: 400 })
    const r = await w.call('settings:setApiKey', 'AIzaBadKey')
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_api_key' } })
    expect(w.settingsStore.get().apiKeyStatus).toBe('invalid')
    const s = await w.call('search:query', 'x')
    expect(s).toMatchObject({ ok: false, error: { code: 'invalid_api_key' } })
  })

  it('stores a key saved offline as unchecked and validates it once back online (spec: Saving a key while offline)', async () => {
    w.net = 'offline'
    const r = await w.call('settings:setApiKey', 'AIzaOfflineKey')
    expect(r).toMatchObject({ ok: true, value: { apiKeyStatus: 'unchecked' } })
    expect(w.apiCalls).toEqual([])
    w.net = 'online'
    await w.settings.recheckApiKey()
    expect(w.settingsStore.get().apiKeyStatus).toBe('valid')
    expect(w.emitted('settings:changed').at(-1)).toMatchObject({ apiKeyStatus: 'valid' })
  })

  it('removes the key', async () => {
    await w.call('settings:setApiKey', 'AIzaValidKey')
    expect((await w.call('settings:clearApiKey')).apiKeyStatus).toBe('missing')
    expect(await w.call('search:query', 'x')).toMatchObject({ ok: false, error: { code: 'no_api_key' } })
  })

  it('accepts a writable folder (spec: Choosing a folder)', async () => {
    const ext = join(w.dir, 'External')
    mkdirSync(ext)
    w.native.pickFolder.mockResolvedValueOnce(ext)
    expect(await w.call('settings:chooseDownloadFolder')).toMatchObject({ ok: true, value: { downloadFolder: ext } })
    // New downloads go there.
    const added = await w.call('jobs:addDownloads', [{ link: { input: 'x', kind: 'youtube_video', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', videoId: 'aaaaaaaaaaa' }, format: 'mp3' }])
    expect(added.added).toHaveLength(1)
  })

  it('rejects a read-only folder and keeps the previous one (spec: Choosing a read-only folder)', async () => {
    if (process.getuid?.() === 0) return
    const ro = join(w.dir, 'ReadOnly')
    mkdirSync(ro)
    chmodSync(ro, 0o555)
    const before = w.settingsStore.get().downloadFolder
    w.native.pickFolder.mockResolvedValueOnce(ro)
    const r = await w.call('settings:chooseDownloadFolder')
    chmodSync(ro, 0o755)
    expect(r).toMatchObject({ ok: false, error: { code: 'folder_not_writable' } })
    expect(w.settingsStore.get().downloadFolder).toBe(before)
  })

  it('resolves null when the picker is cancelled', async () => {
    expect(await w.call('settings:chooseDownloadFolder')).toEqual({ ok: true, value: null })
  })

  it('updates formats and history pause, emitting settings:changed (spec: Pausing from Settings)', async () => {
    const s = await w.call('settings:update', { historyPaused: true, defaultFormat: 'mp4' })
    expect(s).toMatchObject({ historyPaused: true, defaultFormat: 'mp4' })
    expect(w.emitted('settings:changed')).toHaveLength(1)
    await w.call('history:recordPlay', { media: 'youtube', videoId: 'aaaaaaaaaaa', title: 'v' })
    expect(w.history.query().total).toBe(0)
  })
})

describe('tools (spec: Manual update check)', () => {
  it('shows versions and installs a newer yt-dlp on demand', async () => {
    await w.tools.refreshVersions()
    expect(await w.call('tools:getInfo')).toMatchObject({ ytDlpVersion: '2026.12.12', ffmpegVersion: '9.1', ytDlpUpdatedAt: null })
    const r = await w.call('tools:checkYtDlpUpdate')
    expect(r).toMatchObject({ ok: true, value: { ytDlpVersion: '2027.01.05', ytDlpUpdatedAt: 1_000_000, ytDlpCheckedAt: 1_000_000 } })
    expect(w.emitted('tools:changed').length).toBeGreaterThan(0)
  })

  it('reports offline without checking', async () => {
    w.net = 'offline'
    expect(await w.call('tools:checkYtDlpUpdate')).toMatchObject({ ok: false, error: { code: 'offline' } })
  })

  it('runs the background check at most once a day (spec: Daily update)', async () => {
    await w.tools.maybeDailyCheck()
    expect(w.settingsStore.getToolTimes().ytDlpCheckedAt).toBe(1_000_000)
    w.updateOutcome = { status: 'current', version: '2027.01.05' }
    const spy = vi.spyOn(w.tools, 'checkYtDlpUpdate')
    await w.tools.maybeDailyCheck()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('search and history recording (task 11.1)', () => {
  beforeEach(async () => {
    await w.call('settings:setApiKey', 'AIzaValidKey')
    w.apiCalls.length = 0
  })

  it('records searches', async () => {
    await w.call('search:query', 'lofi beats')
    expect(w.history.query().items[0]!.payload).toEqual({ type: 'search', query: 'lofi beats' })
    expect(w.emitted('history:changed')).toHaveLength(1)
  })

  it('records nothing for a search while paused (spec: Pausing history)', async () => {
    await w.call('settings:update', { historyPaused: true })
    expect((await w.call('search:query', 'secret')).ok).toBe(true)
    expect(w.history.query().total).toBe(0)
  })

  it('does not record failed searches', async () => {
    w.searchResponse = () => Response.json(JSON.parse(fixture('youtube/__fixtures__/error-quota.json')), { status: 403 })
    expect(await w.call('search:query', 'x')).toMatchObject({ ok: false, error: { code: 'quota_exceeded' } })
    expect(w.history.query().total).toBe(0)
  })

  it('records YouTube plays with a cached thumbnail and local plays with the Library thumbnail', async () => {
    await w.call('history:recordPlay', { media: 'youtube', videoId: 'aaaaaaaaaaa', title: 'Video', thumbnailUrl: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg' })
    await vi.waitFor(() => expect(w.history.query().items[0]!.thumbnailId).toBe('thumb-x'))
    const item = w.library.add({ title: 'Song', path: '/s.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 1, thumbnailId: 'lib-thumb' })
    await w.call('history:recordPlay', { media: 'local', libraryItemId: item.id, title: 'Song' })
    expect(w.history.query().items[0]).toMatchObject({ thumbnailId: 'lib-thumb', payload: { type: 'play', media: 'local', libraryItemId: item.id } })
    await w.call('history:recordPlay', { media: 'youtube', videoId: 'bad id', title: 'x' } as never)
    expect(w.history.query().total).toBe(2)
  })

  it('deletes entries and clears all without touching the Library (spec: Clearing all history)', async () => {
    const song = w.file('song.mp3')
    w.library.add({ title: 'Song', path: song, source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    await w.call('search:query', 'a')
    await w.call('search:query', 'b')
    const [first] = (await w.call('history:query', {})).items
    await w.call('history:delete', first!.id)
    expect((await w.call('history:query', {})).total).toBe(1)
    await w.call('history:clearAll')
    expect((await w.call('history:query', {})).total).toBe(0)
    expect((await w.call('library:query', {})).total).toBe(1)
    expect(existsSync(song)).toBe(true)
  })
})

describe('library file actions (tasks 10.2, 10.3)', () => {
  it('moves a file to the Trash and removes the entry (spec: Deleting a file)', async () => {
    const path = w.file('a.mp3')
    const item = w.library.add({ title: 'A', path, source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    expect(await w.call('library:deleteFile', item.id)).toEqual({ ok: true, value: undefined })
    expect(w.native.trashItem).toHaveBeenCalledWith(path)
    expect(w.library.get(item.id)).toBeNull()
    expect(w.emitted('library:changed')).toHaveLength(1)
  })

  it('shows the file in Finder/Explorer, or reports it missing', async () => {
    const path = w.file('b.mp3')
    const item = w.library.add({ title: 'B', path, source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    expect((await w.call('library:showInFolder', item.id)).ok).toBe(true)
    expect(w.native.showItemInFolder).toHaveBeenCalledWith(path)
    rmSync(path)
    expect(await w.call('library:showInFolder', item.id)).toMatchObject({ ok: false, error: { code: 'file_missing' } })
    expect(await w.call('library:deleteFile', item.id)).toMatchObject({ ok: false, error: { code: 'file_missing' } })
    expect(await w.call('library:showInFolder', 'nope')).toMatchObject({ ok: false, error: { code: 'not_found' } })
  })

  it('flags a file moved outside the app as missing, then Locate fixes it (spec: File moved / Locating a moved file)', async () => {
    const path = w.file('song.mp3')
    const item = w.library.add({ title: 'Song', path, source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    mkdirSync(join(w.dir, 'Moved'))
    const moved = join(w.dir, 'Moved', 'song.mp3')
    renameSync(path, moved)
    expect(await w.call('library:checkMissing', [item.id])).toEqual([{ id: item.id, missing: true }])
    expect(w.library.get(item.id)!.missing).toBe(true)
    expect(w.emitted('library:changed')).toHaveLength(1)

    w.native.pickFiles.mockResolvedValueOnce([moved])
    const r = await w.call('library:locate', item.id)
    expect(r).toMatchObject({ ok: true, value: { path: moved, missing: false } })
    expect(await w.call('library:checkMissing', [item.id])).toEqual([{ id: item.id, missing: false }])
  })

  it('refuses to locate a different kind of file and handles cancel', async () => {
    const item = w.library.add({ title: 'Song', path: '/gone.mp3', source: 'youtube', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    w.native.pickFiles.mockResolvedValueOnce([w.file('notes.txt')])
    expect(await w.call('library:locate', item.id)).toMatchObject({ ok: false, error: { code: 'unsupported_file' } })
    expect(await w.call('library:locate', item.id)).toEqual({ ok: true, value: null })
    expect(await w.call('library:locate', 'nope')).toMatchObject({ ok: false, error: { code: 'not_found' } })
  })

  it('Remove from library leaves the file on disk', async () => {
    const path = w.file('keep.mp3')
    const item = w.library.add({ title: 'Keep', path, source: 'local', format: 'mp3', kind: 'audio', sizeBytes: 4 })
    await w.call('library:remove', item.id)
    expect(w.library.get(item.id)).toBeNull()
    expect(existsSync(path)).toBe(true)
  })
})

describe('convert:probe', () => {
  it('lists name and size, rejects unreadable files by name, and keeps the others (spec: Unsupported file)', async () => {
    const video = w.file('trip.mov', 'x'.repeat(10))
    const song = w.file('song.mp3', 'x'.repeat(5))
    const junk = w.file('notes.txt')
    w.probeResults.set(video, { hasVideo: true, hasAudio: true, height: 2160, width: 3840, durationSec: 10, videoCodec: 'h264', audioCodec: 'aac', formatName: 'mov', audioBitrate: null })
    w.probeResults.set(song, { hasVideo: false, hasAudio: true, height: null, width: null, durationSec: 3, videoCodec: null, audioCodec: 'mp3', formatName: 'mp3', audioBitrate: 320000 })
    const r = await w.call('convert:probe', [video, junk, song, join(w.dir, 'missing.mov')])
    expect(r.map((p) => [p.name, p.sizeBytes, p.error?.code ?? null])).toEqual([
      ['trip.mov', 10, null],
      ['notes.txt', 4, 'unsupported_file'],
      ['song.mp3', 5, null],
      ['missing.mov', 0, 'file_missing']
    ])
    expect(r[1]!.error!.message).toContain('notes.txt')
    expect(r[0]!.availablePresets).toEqual(['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio'])
    expect(r[2]!.availablePresets).toEqual(['mp3_320']) // Extract audio / MP4 unavailable for audio-only
  })

  it('creates one conversion job per file (spec: Starting a conversion)', async () => {
    const jobs = await w.call('jobs:addConversions', [1, 2, 3].map((i) => ({ inputPath: join(w.dir, `f${i}.mov`), preset: 'mp4_smaller' as const, output: 'download_folder' as const })))
    expect(jobs).toHaveLength(3)
    expect((await w.call('jobs:list')).map((j) => j.kind)).toEqual(['conversion', 'conversion', 'conversion'])
  })
})

describe('links (Paste never calls the YouTube API)', () => {
  const inPlaylist: ParsedLink = { input: 'x', kind: 'youtube_video_in_playlist', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', videoId: 'aaaaaaaaaaa', playlistId: 'PLabc' }

  it('reports the playlist video count via yt-dlp (spec: Watch link inside a playlist)', async () => {
    expect(await w.call('links:playlistInfo', inPlaylist)).toEqual({ ok: true, value: { playlistId: 'PLabc', title: 'Mix', videoCount: 24 } })
    expect(w.playlistCalls).toEqual(['https://www.youtube.com/playlist?list=PLabc'])
    const r = await w.call('jobs:addDownloads', [{ link: inPlaylist, format: 'mp3', playlistChoice: 'all' }])
    expect(r.added).toHaveLength(24)
    expect(w.playlistCalls).toHaveLength(1) // cached
    expect(w.apiCalls).toEqual([]) // no YouTube Data API
  })

  it('downloads pasted links without an API key (spec: Paste without an API key)', async () => {
    expect(w.settingsStore.get().apiKeyStatus).toBe('missing')
    const parsed = await w.call('links:parse', 'https://youtu.be/aaaaaaaaaaa')
    const r = await w.call('jobs:addDownloads', parsed.recognised.map((link) => ({ link, format: 'mp3' as const })))
    expect(r.added).toHaveLength(1)
    expect(w.apiCalls).toEqual([])
  })

  it('maps offline playlist lookups and lists Internet Archive files', async () => {
    w.net = 'offline'
    expect(await w.call('links:playlistInfo', inPlaylist)).toMatchObject({ ok: false, error: { code: 'offline' } })
    w.net = 'online'
    const ia = await w.call('links:archiveInfo', { input: 'x', kind: 'archive_item', url: 'https://archive.org/details/jazzalbum1958', archiveId: 'jazzalbum1958' }, 'mp3')
    expect(ia.ok && ia.value.files.filter((f) => f.preselected).map((f) => f.name)).toEqual(['01 - Blue Morning.mp3', '02 - Night Walk.mp3'])
    const missing = await w.call('links:archiveInfo', { input: 'x', kind: 'archive_item', url: 'https://archive.org/details/nope', archiveId: 'nope' }, 'mp3')
    expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } })
  })
})

describe('connectivity', () => {
  it('waits for the startup probe so the renderer can open on Library when offline', async () => {
    w.net = 'offline'
    void w.monitor.start()
    expect(await w.call('connectivity:get')).toBe('offline')
    w.net = 'online'
    expect(await w.call('connectivity:check')).toBe('online')
  })
})
