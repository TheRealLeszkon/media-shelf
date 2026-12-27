import { dirname, join } from 'node:path'
import type { AppErrorCode, MediaFormat, Mp3Bitrate, Mp4MaxHeight } from '@shared/types'
import { workPrefix } from '../files/naming'

// yt-dlp invocation (task 8.3, design D6/D7): explicit ffmpeg and Deno paths, no user config,
// machine-readable progress, and output into job work files that the runner renames on success.

export interface YtDlpArgsInput {
  url: string
  format: MediaFormat
  mp3Bitrate: Mp3Bitrate
  mp4MaxHeight: Mp4MaxHeight
  destDir: string
  jobId: string
  ffmpegPath: string
  denoPath: string
  cacheDir?: string
}

export const INFO_TAG = '[ms-info] '
export const FILE_TAG = '[ms-file] '
export const PROGRESS_TAG = '[ms-progress] '

export function commonArgs(ffmpegPath: string, denoPath: string, cacheDir?: string): string[] {
  return [
    '--ignore-config',
    '--no-playlist',
    '--ffmpeg-location',
    dirname(ffmpegPath),
    '--js-runtimes',
    `deno:${denoPath}`,
    ...(cacheDir ? ['--cache-dir', cacheDir] : ['--no-cache-dir']),
    '--socket-timeout',
    '20',
    '--retries',
    '3',
    '--no-color'
  ]
}

/** H.264 video up to the chosen height plus M4A/AAC audio, falling back to any codec (re-encoded afterwards). */
export function mp4FormatSelector(height: number): string {
  return [
    `bv*[vcodec^=avc1][height<=${height}]+ba[acodec^=mp4a]`,
    `bv*[vcodec^=avc1][height<=${height}]+ba`,
    `bv*[height<=${height}]+ba`,
    `b[height<=${height}]`,
    'bv*+ba',
    'b'
  ].join('/')
}

export function buildDownloadArgs(i: YtDlpArgsInput): string[] {
  const args = [
    ...commonArgs(i.ffmpegPath, i.denoPath, i.cacheDir),
    '--newline',
    '--progress',
    '--no-simulate',
    '--continue',
    '--no-mtime',
    '--no-overwrites',
    '--print',
    `before_dl:${INFO_TAG}%(.{id,title,thumbnail})j`,
    '--print',
    `after_move:${FILE_TAG}%(filepath)s`,
    '--progress-template',
    `download:${PROGRESS_TAG}%(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s`,
    '-o',
    join(i.destDir, `${workPrefix(i.jobId)}part.%(ext)s`)
  ]
  if (i.format === 'mp3') {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', `${i.mp3Bitrate}K`)
  } else {
    args.push('-f', mp4FormatSelector(i.mp4MaxHeight), '-S', `res:${i.mp4MaxHeight}`, '--merge-output-format', 'mp4')
  }
  args.push('--', i.url)
  return args
}

export function buildPlaylistArgs(url: string, ffmpegPath: string, denoPath: string): string[] {
  return [...commonArgs(ffmpegPath, denoPath).filter((a) => a !== '--no-playlist'), '--yes-playlist', '--flat-playlist', '-J', '--', url]
}

export interface YtDlpProgress {
  downloadedBytes: number | null
  totalBytes: number | null
  speedBps: number | null
  etaSec: number | null
  percent: number | null
}

function num(s: string | undefined): number | null {
  if (!s || s === 'NA' || s === 'None') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export type YtDlpLine =
  | { type: 'progress'; progress: YtDlpProgress }
  | { type: 'info'; id: string; title: string; thumbnail: string | null }
  | { type: 'file'; path: string }
  | null

export function parseLine(line: string): YtDlpLine {
  if (line.startsWith(PROGRESS_TAG)) {
    const [d, t, te, s, e] = line.slice(PROGRESS_TAG.length).trim().split(/\s+/)
    const downloaded = num(d)
    const total = num(t) ?? num(te)
    const percent = downloaded !== null && total ? Math.min(100, (downloaded / total) * 100) : null
    return { type: 'progress', progress: { downloadedBytes: downloaded, totalBytes: total, speedBps: num(s), etaSec: num(e), percent } }
  }
  if (line.startsWith(INFO_TAG)) {
    try {
      const j = JSON.parse(line.slice(INFO_TAG.length)) as { id?: string; title?: string; thumbnail?: string | null }
      return { type: 'info', id: j.id ?? '', title: j.title ?? '', thumbnail: j.thumbnail ?? null }
    } catch {
      return null
    }
  }
  if (line.startsWith(FILE_TAG)) return { type: 'file', path: line.slice(FILE_TAG.length).trim() }
  return null
}

export interface MappedYtDlpError {
  code: AppErrorCode
  /** The failure matches a known extraction-breakage pattern: update yt-dlp and retry once (D6). */
  outdated: boolean
}

const CONNECTION = [
  /Failed to resolve/i,
  /nodename nor servname/i,
  /getaddrinfo failed/i,
  /Name or service not known/i,
  /Temporary failure in name resolution/i,
  /No address associated with hostname/i,
  /Connection refused/i,
  /Connection reset/i,
  /Network is (down|unreachable)/i,
  /No route to host/i,
  /timed out/i,
  /Unable to connect to proxy/i,
  /\[Errno (50|51|60|61|64|65|101|104|110|111|113|11001|11002|10051|10054|10060|10061|10065)\]/,
  /urlopen error/i,
  /TransportError/
]

const AGE = [/Sign in to confirm your age/i, /age[- ]restricted/i, /inappropriate for some users/i]
const MEMBERS = [/members[- ]only/i, /Join this channel to get access/i, /available to this channel's members/i]
const UNAVAILABLE = [
  /Private video/i,
  /Video unavailable/i,
  /This video is unavailable/i,
  /This video (is no longer available|has been removed)/i,
  /removed by the uploader/i,
  /account associated with this video has been terminated/i,
  /is not available in your country/i,
  /The uploader has not made this video available/i,
  /This live event will begin/i,
  /Premieres in/i,
  /HTTP Error 404/i,
  /Incomplete YouTube ID/i
]
const FOLDER = [/unable to open for writing/i, /No space left on device/i, /\[Errno (2|13|28|30)\]/, /Permission denied/i, /Read-only file system/i]
const OUTDATED = [
  /Unable to extract/i,
  /Signature extraction failed/i,
  /nsig extraction failed/i,
  /Failed to extract any player response/i,
  /Unable to decode n-parameter/i,
  /n challenge solving failed/i,
  /HTTP Error 403: Forbidden/i,
  /Did not get any data blocks/i
]

/** Maps yt-dlp stderr to a user-facing error class (task 8.6). Only ERROR lines decide; warnings are context. */
export function mapYtDlpError(stderr: string): MappedYtDlpError {
  const errors = stderr
    .split(/\r?\n/)
    .filter((l) => /^ERROR:/.test(l.trim()))
    .join('\n')
  const text = errors || stderr
  const any = (patterns: RegExp[]) => patterns.some((p) => p.test(text))
  // Content restrictions first: they are definitive whatever else is mentioned.
  if (any(AGE)) return { code: 'age_restricted', outdated: false }
  if (any(MEMBERS)) return { code: 'members_only', outdated: false }
  if (any(UNAVAILABLE)) return { code: 'video_unavailable', outdated: false }
  // Connection failures also print "Confirm you are on the latest version", so check them before OUTDATED.
  if (any(CONNECTION)) return { code: 'offline', outdated: false }
  if (any(FOLDER)) return { code: 'folder_unavailable', outdated: false }
  if (any(OUTDATED)) return { code: 'downloader_outdated', outdated: true }
  return { code: 'unknown', outdated: false }
}

export interface PlaylistJson {
  id?: string
  title?: string
  playlist_count?: number
  entries?: Array<{ id?: string; title?: string; url?: string } | null>
}

export function parsePlaylistJson(json: string): { title: string; entries: Array<{ videoId: string; title: string }>; count: number } | null {
  try {
    const p = JSON.parse(json) as PlaylistJson
    const entries = (p.entries ?? []).filter((e): e is { id: string; title?: string } => !!e?.id && /^[A-Za-z0-9_-]{11}$/.test(e.id))
    return {
      title: p.title ?? 'Playlist',
      entries: entries.map((e) => ({ videoId: e.id, title: e.title ?? e.id })),
      count: entries.length || p.playlist_count || 0
    }
  } catch {
    return null
  }
}
