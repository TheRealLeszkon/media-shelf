// IPC contract between the renderer (via preload) and the main process.
//
// Every invoke channel is listed once in `InvokeContract` with its argument tuple and return type.
// The preload exposes it as `window.mediaShelf` (see `MediaShelfApi`); the main process registers
// one handler per channel. Events flow main -> renderer only, as listed in `EventContract`.

import type {
  AddDownloadsResult,
  ArchiveItemInfo,
  Connectivity,
  ConversionRequest,
  DownloadRequest,
  HistoryEntry,
  HistoryQuery,
  Job,
  LibraryItem,
  LibraryQuery,
  MediaFormat,
  Page,
  ParseLinksResult,
  ParsedLink,
  Platform,
  PlayRequest,
  PlaylistInfo,
  ProbeResult,
  Result,
  SearchErrorCode,
  SearchResponse,
  Settings,
  SettingsPatch,
  StartupMetrics,
  ToolInfo
} from './types'

export interface InvokeContract {
  // ----- app -----
  'app:getPlatform': { args: []; result: Platform }
  /** Renderer calls this once the starting section accepts input. */
  'app:markInputReady': { args: []; result: void }
  'app:getStartupMetrics': { args: []; result: StartupMetrics }
  /** Opens a youtube.com / youtu.be / archive.org URL in the default browser. Other hosts are refused. */
  'app:openExternal': { args: [url: string]; result: Result<void> }

  // ----- settings -----
  'settings:get': { args: []; result: Settings }
  'settings:update': { args: [patch: SettingsPatch]; result: Settings }
  /** Saves the key; validates it when online, otherwise status becomes 'unchecked'. */
  'settings:setApiKey': { args: [key: string]; result: Result<Settings, 'invalid_api_key' | 'unknown'> }
  'settings:clearApiKey': { args: []; result: Settings }
  /** Opens the system folder picker. Resolves null if the user cancelled. */
  'settings:chooseDownloadFolder': { args: []; result: Result<Settings | null, 'folder_not_writable'> }

  // ----- tools -----
  'tools:getInfo': { args: []; result: ToolInfo }
  'tools:checkYtDlpUpdate': { args: []; result: Result<ToolInfo, 'offline' | 'unknown'> }

  // ----- connectivity -----
  'connectivity:get': { args: []; result: Connectivity }
  /** Probes immediately (the "Try again" button). */
  'connectivity:check': { args: []; result: Connectivity }

  // ----- search -----
  'search:query': { args: [query: string]; result: Result<SearchResponse, SearchErrorCode> }

  // ----- links -----
  'links:parse': { args: [text: string]; result: ParseLinksResult }
  'links:playlistInfo': { args: [link: ParsedLink]; result: Result<PlaylistInfo, 'offline' | 'video_unavailable' | 'unknown'> }
  'links:archiveInfo': {
    args: [link: ParsedLink, format: MediaFormat]
    result: Result<ArchiveItemInfo, 'offline' | 'not_found' | 'unknown'>
  }

  // ----- jobs -----
  'jobs:list': { args: []; result: Job[] }
  'jobs:addDownloads': { args: [requests: DownloadRequest[]]; result: AddDownloadsResult }
  'jobs:addConversions': { args: [requests: ConversionRequest[]]; result: Job[] }
  'jobs:cancel': { args: [jobId: string]; result: void }
  'jobs:retry': { args: [jobId: string]; result: Result<Job, 'not_found'> }
  'jobs:clearFinished': { args: []; result: void }

  // ----- conversion -----
  /** Opens the system file picker (multi-select). Resolves [] if cancelled. */
  'convert:pickFiles': { args: []; result: string[] }
  'convert:probe': { args: [paths: string[]]; result: ProbeResult[] }

  // ----- library -----
  'library:query': { args: [query: LibraryQuery]; result: Page<LibraryItem> }
  /** Checks whether files still exist; call for rows currently on screen. */
  'library:checkMissing': { args: [ids: string[]]; result: Array<{ id: string; missing: boolean }> }
  /** Opens a file picker to choose the moved file. Resolves null if cancelled. */
  'library:locate': { args: [id: string]; result: Result<LibraryItem | null, 'not_found' | 'unsupported_file'> }
  /** Removes only the Library entry; the file is untouched. */
  'library:remove': { args: [id: string]; result: void }
  /** Moves the file to Trash / Recycle Bin and removes the entry. The renderer confirms first. */
  'library:deleteFile': { args: [id: string]; result: Result<void, 'file_missing' | 'not_found' | 'unknown'> }
  'library:showInFolder': { args: [id: string]; result: Result<void, 'file_missing' | 'not_found'> }

  // ----- history -----
  'history:query': { args: [query: HistoryQuery]; result: Page<HistoryEntry> }
  'history:delete': { args: [id: string]; result: void }
  'history:clearAll': { args: []; result: void }
  /** Renderer reports plays; main records them unless history is paused. Searches, downloads and conversions are recorded by main. */
  'history:recordPlay': { args: [play: PlayRequest]; result: void }
}

export interface EventContract {
  'connectivity:changed': Connectivity
  /** Full job list after any change; throttled by main to at most ~4 per second. */
  'jobs:changed': Job[]
  /** A job completed and its Library entry was created; Library views should refresh. */
  'library:changed': void
  'history:changed': void
  'settings:changed': Settings
  'tools:changed': ToolInfo
}

export type InvokeChannel = keyof InvokeContract
export type EventChannel = keyof EventContract

export type InvokeArgs<C extends InvokeChannel> = InvokeContract[C]['args']
export type InvokeResult<C extends InvokeChannel> = InvokeContract[C]['result']

export const INVOKE_CHANNELS = [
  'app:getPlatform',
  'app:markInputReady',
  'app:getStartupMetrics',
  'app:openExternal',
  'settings:get',
  'settings:update',
  'settings:setApiKey',
  'settings:clearApiKey',
  'settings:chooseDownloadFolder',
  'tools:getInfo',
  'tools:checkYtDlpUpdate',
  'connectivity:get',
  'connectivity:check',
  'search:query',
  'links:parse',
  'links:playlistInfo',
  'links:archiveInfo',
  'jobs:list',
  'jobs:addDownloads',
  'jobs:addConversions',
  'jobs:cancel',
  'jobs:retry',
  'jobs:clearFinished',
  'convert:pickFiles',
  'convert:probe',
  'library:query',
  'library:checkMissing',
  'library:locate',
  'library:remove',
  'library:deleteFile',
  'library:showInFolder',
  'history:query',
  'history:delete',
  'history:clearAll',
  'history:recordPlay'
] as const satisfies readonly InvokeChannel[]

export const EVENT_CHANNELS = [
  'connectivity:changed',
  'jobs:changed',
  'library:changed',
  'history:changed',
  'settings:changed',
  'tools:changed'
] as const satisfies readonly EventChannel[]

/** The API the preload exposes on `window.mediaShelf`. */
export interface MediaShelfApi {
  invoke<C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>): Promise<InvokeResult<C>>
  /** Subscribes to a main-process event. Returns an unsubscribe function. */
  on<E extends EventChannel>(event: E, listener: (payload: EventContract[E]) => void): () => void
  /** Absolute path of a File from drag and drop (Electron webUtils). */
  getPathForFile(file: File): string
}

declare global {
  interface Window {
    mediaShelf: MediaShelfApi
  }
}
