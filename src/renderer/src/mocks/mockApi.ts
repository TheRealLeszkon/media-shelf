// Full in-memory implementation of MediaShelfApi for tests and the browser preview.
// Every invoke channel is implemented; behaviour is controlled through public fields and helpers
// (connectivity, search mode, API key state, library/history size, job progress events, failures).

import type { EventChannel, EventContract, InvokeArgs, InvokeChannel, InvokeResult, MediaShelfApi } from '@shared/ipc'
import type {
  ArchiveItemInfo,
  Connectivity,
  ConversionRequest,
  DownloadRequest,
  HistoryEntry,
  Job,
  LibraryItem,
  ParsedLink,
  ParseLinksResult,
  Platform,
  PlaylistInfo,
  ProbeResult,
  Result,
  SearchErrorCode,
  SearchResult,
  Settings,
  StartupMetrics,
  ToolInfo
} from '@shared/types'
import { DEFAULT_SETTINGS, DEFAULT_TOOLS, makeHistoryEntries, makeLibraryItems, makeSearchResults } from './fixtures'

export type SearchMode = 'results' | 'empty' | SearchErrorCode

export interface MockOptions {
  platform?: Platform
  connectivity?: Connectivity
  settings?: Partial<Settings>
  /** Items, or a count to generate. */
  library?: LibraryItem[] | number
  history?: HistoryEntry[] | number
  jobs?: Job[]
  search?: SearchMode
  tools?: Partial<ToolInfo>
  /** Artificial latency for every invoke, in ms (0 = next microtask). */
  latency?: number
}

type Handlers = { [C in InvokeChannel]: (...args: InvokeArgs<C>) => InvokeResult<C> | Promise<InvokeResult<C>> }

export const SEARCH_ERRORS: Record<SearchErrorCode, string> = {
  offline: 'No internet connection.',
  no_api_key: 'No YouTube API key is configured.',
  quota_exceeded: 'The daily YouTube quota is used up.',
  invalid_api_key: 'YouTube rejected the API key.',
  unknown: 'Something went wrong while searching.'
}

const ok = <T,>(value: T) => ({ ok: true as const, value })
const err = <E extends string>(code: E, message: string) => ({ ok: false as const, error: { code, message } })

/** Simple link parser mirroring the main-process rules closely enough for UI tests. */
export function mockParseLinks(text: string): ParseLinksResult {
  const recognised: ParsedLink[] = []
  const unrecognised: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const input = raw.trim()
    if (!input) continue
    const list = /[?&]list=([\w-]+)/.exec(input)?.[1]
    const vid = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{6,})/.exec(input)?.[1]
    const archive = /archive\.org\/details\/([^/?#\s]+)(?:\/([^?#\s]+))?/.exec(input)
    if (vid && list) {
      recognised.push({ input, kind: 'youtube_video_in_playlist', url: `https://www.youtube.com/watch?v=${vid}&list=${list}`, videoId: vid, playlistId: list })
    } else if (vid) {
      recognised.push({ input, kind: 'youtube_video', url: `https://www.youtube.com/watch?v=${vid}`, videoId: vid })
    } else if (list && /youtube\.com\/playlist/.test(input)) {
      recognised.push({ input, kind: 'youtube_playlist', url: `https://www.youtube.com/playlist?list=${list}`, playlistId: list })
    } else if (archive) {
      const [, id, file] = archive
      recognised.push(
        file
          ? { input, kind: 'archive_file', url: `https://archive.org/details/${id}/${file}`, archiveId: id, archiveFile: decodeURIComponent(file) }
          : { input, kind: 'archive_item', url: `https://archive.org/details/${id}`, archiveId: id }
      )
    } else unrecognised.push(input)
  }
  return { recognised, unrecognised }
}

function defaultProbe(path: string): ProbeResult {
  const name = path.split(/[\\/]/).pop() ?? path
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const base = { path, name, sizeBytes: 1_000_000 + name.length * 12345, durationSec: 180 }
  if (['mp3', 'flac', 'wav', 'm4a', 'ogg'].includes(ext)) {
    return { ...base, hasVideo: false, hasAudio: true, height: null, availablePresets: ['mp3_320'] }
  }
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) {
    return { ...base, hasVideo: true, hasAudio: true, height: name.includes('4k') ? 2160 : 1080, availablePresets: ['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio'] }
  }
  return {
    ...base,
    hasVideo: false,
    hasAudio: false,
    height: null,
    durationSec: null,
    availablePresets: [],
    error: { code: 'unsupported_file', message: `"${name}" has no readable audio or video.` }
  }
}

export class MockMediaShelf {
  platform: Platform
  connectivity: Connectivity
  settings: Settings
  library: LibraryItem[]
  history: HistoryEntry[]
  jobs: Job[]
  tools: ToolInfo
  searchMode: SearchMode
  latency: number
  metrics: StartupMetrics = { launchedAt: Date.now() - 2000, windowVisibleMs: 312, inputReadyMs: 845 }
  /** Every invoke, in order. */
  calls: Array<{ channel: InvokeChannel; args: unknown[] }> = []
  /** Ids reported as missing by library:checkMissing. */
  missingIds = new Set<string>()
  /** What connectivity:check reports (defaults to current state). */
  checkResult: Connectivity | null = null
  pickFilesResult: string[] = []
  probeOverride: ((path: string) => ProbeResult) | null = null
  searchResults: (query: string) => SearchResult[] = (q) => makeSearchResults(q)
  playlistInfo: (link: ParsedLink) => Result<PlaylistInfo, 'offline' | 'video_unavailable' | 'unknown'> = (link) =>
    ok({ playlistId: link.playlistId ?? 'PL', title: 'Mixtape', videoCount: 24 })
  archiveInfo: (link: ParsedLink) => Result<ArchiveItemInfo, 'offline' | 'not_found' | 'unknown'> = (link) =>
    ok({
      archiveId: link.archiveId ?? 'item',
      title: 'Live at the Hall',
      needsConversion: false,
      files: [
        { name: '01 Opening.mp3', format: 'VBR MP3', sizeBytes: 5_000_000, kind: 'audio', preselected: true },
        { name: '01 Opening.flac', format: 'Flac', sizeBytes: 30_000_000, kind: 'audio', preselected: false },
        { name: '02 Encore.mp3', format: 'VBR MP3', sizeBytes: 6_000_000, kind: 'audio', preselected: true },
        { name: '02 Encore.flac', format: 'Flac', sizeBytes: 34_000_000, kind: 'audio', preselected: false }
      ]
    })
  /** 'unchecked': online, but the key couldn't be validated right now (main returns ok with status unchecked). */
  setApiKeyResult: 'valid' | 'invalid' | 'unchecked' | null = null
  chooseFolderResult: Result<Settings | null, 'folder_not_writable'> | { pick: string } = { pick: '/Volumes/External/Media' }
  locateResult: Result<LibraryItem | null, 'not_found' | 'unsupported_file'> | null = null
  toolUpdateVersion: string | null = '2026.12.24'

  private listeners = new Map<EventChannel, Set<(payload: unknown) => void>>()
  private failures = new Map<InvokeChannel, Error>()
  private gates = new Map<InvokeChannel, { promise: Promise<void>; release: () => void }>()
  private nextJobId = 1
  private jobUrls = new Map<string, string>()

  readonly api: MediaShelfApi

  constructor(opts: MockOptions = {}) {
    this.platform = opts.platform ?? 'darwin'
    this.connectivity = opts.connectivity ?? 'online'
    this.settings = { ...DEFAULT_SETTINGS, ...opts.settings }
    this.library = typeof opts.library === 'number' ? makeLibraryItems(opts.library) : [...(opts.library ?? [])]
    this.history = typeof opts.history === 'number' ? makeHistoryEntries(opts.history) : [...(opts.history ?? [])]
    this.jobs = [...(opts.jobs ?? [])]
    this.tools = { ...DEFAULT_TOOLS, ...opts.tools }
    this.searchMode = opts.search ?? 'results'
    this.latency = opts.latency ?? 0
    const handlers = this.handlers()
    this.api = {
      invoke: (async (channel: InvokeChannel, ...args: unknown[]) => {
        this.calls.push({ channel, args })
        if (this.latency > 0) await new Promise((r) => setTimeout(r, this.latency))
        else await Promise.resolve()
        const gate = this.gates.get(channel)
        if (gate) await gate.promise
        const failure = this.failures.get(channel)
        if (failure) {
          this.failures.delete(channel)
          throw failure
        }
        const handler = handlers[channel] as (...a: unknown[]) => unknown
        return handler(...args)
      }) as MediaShelfApi['invoke'],
      on: ((event: EventChannel, listener: (payload: unknown) => void) => {
        let set = this.listeners.get(event)
        if (!set) this.listeners.set(event, (set = new Set()))
        set.add(listener)
        return () => set.delete(listener)
      }) as MediaShelfApi['on'],
      getPathForFile: (file: File) => `/Users/me/Dropped/${file.name}`
    }
  }

  // ----- control helpers -----

  emit<E extends EventChannel>(event: E, payload: EventContract[E]): void {
    for (const l of this.listeners.get(event) ?? []) l(payload)
  }

  listenerCount(event: EventChannel): number {
    return this.listeners.get(event)?.size ?? 0
  }

  setConnectivity(c: Connectivity): void {
    this.connectivity = c
    this.emit('connectivity:changed', c)
  }

  /** The next call to `channel` rejects with this error (simulates an IPC/main failure). */
  failNext(channel: InvokeChannel, message = 'Something went wrong'): void {
    this.failures.set(channel, new Error(message))
  }

  /** Calls to `channel` wait until the returned function is called (to observe loading states). */
  hold(channel: InvokeChannel): () => void {
    let release!: () => void
    const promise = new Promise<void>((r) => (release = r))
    const gate = {
      promise,
      release: () => {
        this.gates.delete(channel)
        release()
      }
    }
    this.gates.set(channel, gate)
    return gate.release
  }

  callsTo<C extends InvokeChannel>(channel: C): Array<InvokeArgs<C>> {
    return this.calls.filter((c) => c.channel === channel).map((c) => c.args as InvokeArgs<C>)
  }

  updateJob(id: string, patch: Partial<Job>): void {
    this.jobs = this.jobs.map((j) => (j.id === id ? { ...j, ...patch, updatedAt: Date.now() } : j))
    this.emit('jobs:changed', this.jobs)
  }

  makeJob(partial: Partial<Job> = {}): Job {
    const id = `job-${this.nextJobId++}`
    const now = Date.now()
    return {
      id,
      kind: 'download',
      source: 'youtube',
      state: 'waiting',
      title: `Job ${id}`,
      format: 'mp3',
      progress: { percent: null, speedBps: null, etaSec: null },
      createdAt: now,
      updatedAt: now,
      ...partial
    }
  }

  private setSettings(patch: Partial<Settings>): Settings {
    this.settings = { ...this.settings, ...patch }
    this.emit('settings:changed', this.settings)
    return this.settings
  }

  private handlers(): Handlers {
    return {
      'app:getPlatform': () => this.platform,
      'app:markInputReady': () => undefined,
      'app:getStartupMetrics': () => this.metrics,
      'app:openExternal': (url) =>
        /^https:\/\/(www\.)?(youtube\.com|youtu\.be|archive\.org)\//.test(url) ? ok(undefined) : err('unknown', 'Only YouTube and Internet Archive links can be opened.'),

      'settings:get': () => this.settings,
      'settings:update': (patch) => this.setSettings(patch),
      'settings:setApiKey': (key) => {
        if (!key.trim()) return err('invalid_api_key', 'Enter an API key.')
        if (this.connectivity === 'offline') return ok(this.setSettings({ apiKeyStatus: 'unchecked' }))
        const verdict = this.setApiKeyResult ?? (key.startsWith('bad') ? 'invalid' : 'valid')
        if (verdict === 'unchecked') return ok(this.setSettings({ apiKeyStatus: 'unchecked' }))
        if (verdict === 'invalid') {
          this.setSettings({ apiKeyStatus: 'invalid' })
          return err('invalid_api_key', 'YouTube rejected this key.')
        }
        return ok(this.setSettings({ apiKeyStatus: 'valid' }))
      },
      'settings:clearApiKey': () => this.setSettings({ apiKeyStatus: 'missing' }),
      'settings:chooseDownloadFolder': () => {
        const r = this.chooseFolderResult
        if ('pick' in r) return ok(this.setSettings({ downloadFolder: r.pick }))
        return r
      },

      'tools:getInfo': () => this.tools,
      'tools:checkYtDlpUpdate': () => {
        if (this.connectivity === 'offline') return err('offline', 'No internet connection.')
        if (this.toolUpdateVersion && this.toolUpdateVersion !== this.tools.ytDlpVersion) {
          this.tools = { ...this.tools, ytDlpVersion: this.toolUpdateVersion, ytDlpUpdatedAt: Date.now(), ytDlpCheckedAt: Date.now() }
        } else this.tools = { ...this.tools, ytDlpCheckedAt: Date.now() }
        this.emit('tools:changed', this.tools)
        return ok(this.tools)
      },

      'connectivity:get': () => this.connectivity,
      'connectivity:check': () => {
        const next = this.checkResult ?? this.connectivity
        if (next !== this.connectivity) this.setConnectivity(next)
        return next
      },

      'search:query': (query) => {
        const mode: SearchMode = this.connectivity === 'offline' ? 'offline' : this.settings.apiKeyStatus === 'missing' && this.searchMode === 'results' ? 'no_api_key' : this.searchMode
        if (mode === 'results') return ok({ query, results: this.searchResults(query), fromCache: false })
        if (mode === 'empty') return ok({ query, results: [], fromCache: false })
        return err(mode, SEARCH_ERRORS[mode])
      },

      'links:parse': (text) => mockParseLinks(text),
      'links:playlistInfo': (link) => (this.connectivity === 'offline' ? err('offline', 'No internet connection.') : this.playlistInfo(link)),
      'links:archiveInfo': (link) => (this.connectivity === 'offline' ? err('offline', 'No internet connection.') : this.archiveInfo(link)),

      'jobs:list': () => this.jobs,
      'jobs:addDownloads': (requests: DownloadRequest[]) => {
        const added: Job[] = []
        const duplicates: string[] = []
        for (const r of requests) {
          const dup = [...this.jobs, ...added].some(
            (j) => this.jobUrls.get(j.id) === r.link.url && j.format === r.format && ['waiting', 'waiting_for_connection', 'running', 'paused'].includes(j.state)
          )
          if (dup) {
            duplicates.push(r.link.input)
            continue
          }
          const job = this.makeJob({
            kind: 'download',
            source: r.link.kind.startsWith('archive') ? 'archive' : 'youtube',
            state: this.connectivity === 'offline' ? 'waiting_for_connection' : 'waiting',
            title: r.titleHint ?? r.link.input,
            format: r.format
          })
          this.jobUrls.set(job.id, r.link.url)
          added.push(job)
        }
        this.jobs = [...this.jobs, ...added]
        if (added.length) this.emit('jobs:changed', this.jobs)
        return { added, duplicates }
      },
      'jobs:addConversions': (requests: ConversionRequest[]) => {
        const added = requests.map((r) =>
          this.makeJob({
            kind: 'conversion',
            source: 'local',
            title: r.inputPath.split(/[\\/]/).pop() ?? r.inputPath,
            format: r.preset === 'mp4_compatible' || r.preset === 'mp4_smaller' ? 'mp4' : 'mp3',
            preset: r.preset
          })
        )
        this.jobs = [...this.jobs, ...added]
        this.emit('jobs:changed', this.jobs)
        return added
      },
      'jobs:cancel': (id) => this.updateJob(id, { state: 'cancelled', progress: { percent: null, speedBps: null, etaSec: null } }),
      'jobs:retry': (id) => {
        const job = this.jobs.find((j) => j.id === id)
        if (!job) return err('not_found', 'That job no longer exists.')
        this.updateJob(id, { state: this.connectivity === 'offline' && job.kind === 'download' ? 'waiting_for_connection' : 'waiting', error: undefined })
        return ok(this.jobs.find((j) => j.id === id)!)
      },
      'jobs:clearFinished': () => {
        this.jobs = this.jobs.filter((j) => !['completed', 'failed', 'cancelled'].includes(j.state))
        this.emit('jobs:changed', this.jobs)
      },

      'convert:pickFiles': () => this.pickFilesResult,
      'convert:probe': (paths) => paths.map((p) => (this.probeOverride ?? defaultProbe)(p)),

      'library:query': (q) => {
        const text = q.text?.trim().toLowerCase()
        let items = this.library.filter((i) => (!text || i.title.toLowerCase().includes(text)) && (!q.kind || q.kind === 'all' || i.kind === q.kind))
        const sort = q.sort ?? 'date_desc'
        items = [...items].sort((a, b) =>
          sort === 'date_asc' ? a.createdAt - b.createdAt : sort === 'title_asc' ? a.title.localeCompare(b.title) : sort === 'size_desc' ? b.sizeBytes - a.sizeBytes : b.createdAt - a.createdAt
        )
        const offset = q.offset ?? 0
        return { items: items.slice(offset, offset + (q.limit ?? 100)), total: items.length }
      },
      'library:checkMissing': (ids) =>
        ids.map((id) => {
          const missing = this.missingIds.has(id)
          this.library = this.library.map((i) => (i.id === id ? { ...i, missing } : i))
          return { id, missing }
        }),
      'library:locate': (id) => {
        if (this.locateResult) return this.locateResult
        const item = this.library.find((i) => i.id === id)
        if (!item) return err('not_found', 'That entry no longer exists.')
        this.missingIds.delete(id)
        const updated = { ...item, missing: false, path: `/Users/me/Moved/${item.title}.${item.format}` }
        this.library = this.library.map((i) => (i.id === id ? updated : i))
        return ok(updated)
      },
      'library:remove': (id) => {
        this.library = this.library.filter((i) => i.id !== id)
        this.emit('library:changed', undefined)
      },
      'library:deleteFile': (id) => {
        const item = this.library.find((i) => i.id === id)
        if (!item) return err('not_found', 'That entry no longer exists.')
        if (this.missingIds.has(id)) return err('file_missing', "The file couldn't be found.")
        this.library = this.library.filter((i) => i.id !== id)
        this.emit('library:changed', undefined)
        return ok(undefined)
      },
      'library:showInFolder': (id) => (this.missingIds.has(id) ? err('file_missing', "The file couldn't be found.") : ok(undefined)),

      'history:query': (q) => {
        const text = q.text?.trim().toLowerCase()
        const items = this.history
          .filter((h) => !q.type || q.type === 'all' || h.payload.type === q.type)
          .filter((h) => !text || JSON.stringify(h.payload).toLowerCase().includes(text))
          .sort((a, b) => b.createdAt - a.createdAt)
        const offset = q.offset ?? 0
        return { items: items.slice(offset, offset + (q.limit ?? 100)), total: items.length }
      },
      'history:delete': (id) => {
        this.history = this.history.filter((h) => h.id !== id)
        this.emit('history:changed', undefined)
      },
      'history:clearAll': () => {
        this.history = []
        this.emit('history:changed', undefined)
      },
      'history:recordPlay': (play) => {
        if (this.settings.historyPaused) return
        this.history = [
          {
            id: `h-play-${Date.now()}-${this.history.length}`,
            createdAt: Date.now(),
            thumbnailId: null,
            payload: play.media === 'youtube' ? { type: 'play', media: 'youtube', videoId: play.videoId, title: play.title, thumbnailUrl: play.thumbnailUrl } : { type: 'play', media: 'local', libraryItemId: play.libraryItemId, title: play.title }
          },
          ...this.history
        ]
        this.emit('history:changed', undefined)
      }
    }
  }
}

export function createMockApi(opts?: MockOptions): MockMediaShelf {
  return new MockMediaShelf(opts)
}
