// Domain types shared by the main process, job runner, preload and renderer.
// Changing anything here is a contract change: main and renderer must both follow.

export type Platform = 'darwin' | 'win32'

// ---------- Results and errors ----------

export type Result<T, E extends string = AppErrorCode> =
  | { ok: true; value: T }
  | { ok: false; error: AppError<E> }

export interface AppError<E extends string = AppErrorCode> {
  code: E
  /** Plain-language message, safe to show to the user as-is. */
  message: string
}

export type AppErrorCode =
  // connectivity
  | 'offline'
  // youtube search / api key
  | 'no_api_key'
  | 'quota_exceeded'
  | 'invalid_api_key'
  // downloads
  | 'video_unavailable'
  | 'age_restricted'
  | 'members_only'
  | 'not_embeddable'
  | 'folder_unavailable'
  | 'folder_not_writable'
  | 'unsupported_link'
  | 'unsupported_file'
  | 'downloader_outdated'
  // library
  | 'file_missing'
  | 'not_found'
  // generic
  | 'cancelled'
  | 'unknown'

// ---------- Settings ----------

export type MediaFormat = 'mp3' | 'mp4'
export type Mp3Bitrate = 320 | 192
export type Mp4MaxHeight = 1080 | 720 | 480 | 360

export type ApiKeyStatus =
  | 'missing'
  /** Saved while offline; will be checked when back online. */
  | 'unchecked'
  | 'valid'
  | 'invalid'

export interface Settings {
  apiKeyStatus: ApiKeyStatus
  /** Absolute path of the download folder. */
  downloadFolder: string
  defaultFormat: MediaFormat
  mp3Bitrate: Mp3Bitrate
  mp4MaxHeight: Mp4MaxHeight
  historyPaused: boolean
  /** Where conversions are saved by default. */
  conversionOutput: ConversionOutput
}

/** Fields the renderer may change through settings.update. The API key and folder have dedicated calls. */
export type SettingsPatch = Partial<
  Pick<Settings, 'defaultFormat' | 'mp3Bitrate' | 'mp4MaxHeight' | 'historyPaused' | 'conversionOutput'>
>

export interface ToolInfo {
  ytDlpVersion: string | null
  ffmpegVersion: string | null
  /** Epoch ms of the last successful yt-dlp update, or null if never updated. */
  ytDlpUpdatedAt: number | null
  /** Epoch ms of the last update check. */
  ytDlpCheckedAt: number | null
  updateInProgress: boolean
}

export interface StartupMetrics {
  /** Epoch ms when the app process started. */
  launchedAt: number
  /** ms from launch to the window becoming visible. */
  windowVisibleMs: number | null
  /** ms from launch to the starting section accepting input. */
  inputReadyMs: number | null
}

// ---------- Connectivity ----------

export type Connectivity = 'online' | 'offline'

// ---------- YouTube search ----------

export interface SearchResult {
  videoId: string
  title: string
  channelTitle: string
  /** Duration in seconds; null for live streams or if unknown. */
  durationSec: number | null
  /** Remote thumbnail URL (search results are online-only). */
  thumbnailUrl: string
  publishedAt: string
}

export interface SearchResponse {
  query: string
  results: SearchResult[]
  /** True when served from the local cache without an API call. */
  fromCache: boolean
}

export type SearchErrorCode = 'offline' | 'no_api_key' | 'quota_exceeded' | 'invalid_api_key' | 'unknown'

// ---------- Links (Paste tab) ----------

export type LinkKind =
  | 'youtube_video'
  /** A video URL that also carries a playlist id. */
  | 'youtube_video_in_playlist'
  | 'youtube_playlist'
  | 'archive_item'
  | 'archive_file'

export interface ParsedLink {
  /** The original line as pasted (trimmed). */
  input: string
  kind: LinkKind
  /** Canonical URL used for de-duplication and downloading. */
  url: string
  videoId?: string
  playlistId?: string
  /** Internet Archive identifier. */
  archiveId?: string
  /** Internet Archive file name for archive_file links. */
  archiveFile?: string
}

export interface ParseLinksResult {
  recognised: ParsedLink[]
  /** Lines that were not supported links (blank lines are dropped silently). */
  unrecognised: string[]
}

export interface PlaylistInfo {
  playlistId: string
  title: string
  videoCount: number
}

export interface ArchiveFile {
  name: string
  format: string
  sizeBytes: number | null
  kind: 'audio' | 'video'
  /** True when the app preselects this file for the requested format. */
  preselected: boolean
}

export interface ArchiveItemInfo {
  archiveId: string
  title: string
  files: ArchiveFile[]
  /** True when no file matches the requested format and the app will convert. */
  needsConversion: boolean
}

// ---------- Jobs (Activity) ----------

export type JobKind = 'download' | 'conversion'

export type JobState =
  | 'waiting'
  | 'waiting_for_connection'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type JobSource = 'youtube' | 'archive' | 'local'

export type ConversionPreset = 'mp3_320' | 'mp4_compatible' | 'mp4_smaller' | 'extract_audio'

export type ConversionOutput = 'download_folder' | 'next_to_original'

export interface DownloadRequest {
  link: ParsedLink
  format: MediaFormat
  /** For playlist links: download the single video or the whole playlist. */
  playlistChoice?: 'video' | 'all'
  /** For archive items: file names chosen in the file picker. */
  archiveFiles?: string[]
  /** Title known up front (e.g. from a search result), shown until the real title is resolved. */
  titleHint?: string
}

export interface ConversionRequest {
  /** Absolute path of the input file. */
  inputPath: string
  preset: ConversionPreset
  output: ConversionOutput
}

export interface JobProgress {
  /** 0..100, or null when unknown. */
  percent: number | null
  /** Bytes per second (downloads only). */
  speedBps: number | null
  /** Seconds remaining (downloads only). */
  etaSec: number | null
}

export interface Job {
  id: string
  kind: JobKind
  source: JobSource
  state: JobState
  title: string
  format: MediaFormat
  /** Set for conversions. */
  preset?: ConversionPreset
  progress: JobProgress
  /** Final output path once completed. */
  outputPath?: string
  error?: AppError
  /** Epoch ms. */
  createdAt: number
  updatedAt: number
}

export interface AddDownloadsResult {
  added: Job[]
  /** Inputs skipped because the same link+format is already waiting or running. */
  duplicates: string[]
}

export interface ProbeResult {
  path: string
  name: string
  sizeBytes: number
  hasVideo: boolean
  hasAudio: boolean
  /** Video height in pixels, if it has video. */
  height: number | null
  durationSec: number | null
  /** Presets that can be applied to this file. */
  availablePresets: ConversionPreset[]
  /** Present when the file has no readable audio or video. */
  error?: AppError
}

// ---------- Library ----------

export type MediaKind = 'audio' | 'video'

export interface LibraryItem {
  id: string
  title: string
  path: string
  source: JobSource
  format: string
  kind: MediaKind
  sizeBytes: number
  /** Epoch ms. */
  createdAt: number
  /** Last known missing state (refresh with library.checkMissing). */
  missing: boolean
  /** Use with mediaUrl(); null if no thumbnail was cached. */
  thumbnailId: string | null
  /** Original YouTube video id or archive id, if any. */
  sourceId: string | null
}

export type LibrarySort = 'date_desc' | 'date_asc' | 'title_asc' | 'size_desc'

export interface LibraryQuery {
  text?: string
  kind?: MediaKind | 'all'
  sort?: LibrarySort
  offset?: number
  limit?: number
}

export interface Page<T> {
  items: T[]
  total: number
}

// ---------- History ----------

export type HistoryType = 'search' | 'play' | 'download' | 'conversion' | 'failure'

export type HistoryPayload =
  | { type: 'search'; query: string }
  | { type: 'play'; media: 'youtube'; videoId: string; title: string; thumbnailUrl?: string }
  | { type: 'play'; media: 'local'; libraryItemId: string; title: string }
  | { type: 'download'; title: string; format: MediaFormat; libraryItemId?: string }
  | { type: 'conversion'; title: string; preset: ConversionPreset; libraryItemId?: string }
  | {
      type: 'failure'
      title: string
      jobKind: JobKind
      error: AppError
      /** Enough to queue the job again. */
      retry: { download: DownloadRequest } | { conversion: ConversionRequest }
    }

export interface HistoryEntry {
  id: string
  /** Epoch ms. */
  createdAt: number
  /** Cached thumbnail, if any; use with mediaUrl(). */
  thumbnailId: string | null
  payload: HistoryPayload
}

export interface HistoryQuery {
  text?: string
  type?: HistoryType | 'all'
  offset?: number
  limit?: number
}

// ---------- Playback ----------

export type PlayRequest =
  | { media: 'youtube'; videoId: string; title: string; thumbnailUrl?: string }
  | { media: 'local'; libraryItemId: string; title: string }

// ---------- media:// URLs ----------

/** URL the renderer uses to load a Library file or cached thumbnail through the privileged scheme. */
export function mediaUrl(kind: 'item' | 'thumb', id: string): string {
  return `media://${kind}/${encodeURIComponent(id)}`
}
