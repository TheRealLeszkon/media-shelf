import type { ArchiveItemInfo, Connectivity, MediaFormat, ParsedLink, PlaylistInfo, Result } from '@shared/types'
import { fetchArchiveMetadata, rankArchiveFiles } from '../archive/archive'
import { appError, AppFailure } from '../errors'
import { OfflineError, type FetchFn } from '../net/errors'
import { mapYtDlpError, parsePlaylistJson } from '../ytdlp/ytdlp'
import { playlistUrl } from './parse'

// Paste-tab lookups (task 8.7 main side). Playlists are listed with yt-dlp, never the YouTube Data API.

const PLAYLIST_TTL_MS = 10 * 60 * 1000

export function isValidPlaylistId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(id)
}

export interface PlaylistLister {
  /** Runs yt-dlp --flat-playlist -J; resolves stdout or the stderr of a failed run. */
  (url: string): Promise<{ ok: true; stdout: string } | { ok: false; stderr: string }>
}

export class LinkService {
  private playlists = new Map<string, { at: number; title: string; entries: Array<{ videoId: string; title: string }> }>()

  constructor(
    private readonly deps: {
      listPlaylist: PlaylistLister
      fetchFn: FetchFn
      connectivity: () => Connectivity
      reportOffline: () => void
      now?: () => number
    }
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private async loadPlaylist(id: string): Promise<Result<{ title: string; entries: Array<{ videoId: string; title: string }> }, 'offline' | 'video_unavailable' | 'unknown'>> {
    const cached = this.playlists.get(id)
    if (cached && this.now() - cached.at < PLAYLIST_TTL_MS) return { ok: true, value: cached }
    if (this.deps.connectivity() === 'offline') return { ok: false, error: appError('offline') }
    const r = await this.deps.listPlaylist(playlistUrl(id))
    if (!r.ok) {
      const code = mapYtDlpError(r.stderr).code
      if (code === 'offline') {
        this.deps.reportOffline()
        return { ok: false, error: appError('offline') }
      }
      if (code === 'video_unavailable') return { ok: false, error: appError('video_unavailable', 'This playlist isn’t available. It may be private or deleted.') }
      return { ok: false, error: appError('unknown') }
    }
    const parsed = parsePlaylistJson(r.stdout)
    if (!parsed) return { ok: false, error: appError('unknown') }
    const value = { at: this.now(), title: parsed.title, entries: parsed.entries }
    this.playlists.set(id, value)
    return { ok: true, value }
  }

  async playlistInfo(link: ParsedLink): Promise<Result<PlaylistInfo, 'offline' | 'video_unavailable' | 'unknown'>> {
    const id = link?.playlistId
    if (!isValidPlaylistId(id)) return { ok: false, error: appError('unknown') }
    const r = await this.loadPlaylist(id)
    if (!r.ok) return r
    return { ok: true, value: { playlistId: id, title: r.value.title, videoCount: r.value.entries.length } }
  }

  /** For JobService: the playlist's videos. The id is renderer input, so it is validated like playlistInfo does. */
  async resolvePlaylist(id: unknown): Promise<Result<Array<{ videoId: string; title: string }>, 'offline' | 'video_unavailable' | 'unknown'>> {
    if (!isValidPlaylistId(id)) return { ok: false, error: appError('unknown') }
    const r = await this.loadPlaylist(id)
    return r.ok ? { ok: true, value: r.value.entries } : r
  }

  async archiveInfo(link: ParsedLink, format: MediaFormat): Promise<Result<ArchiveItemInfo, 'offline' | 'not_found' | 'unknown'>> {
    const id = link?.archiveId
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id)) return { ok: false, error: appError('not_found') }
    const fmt: MediaFormat = format === 'mp4' ? 'mp4' : 'mp3'
    try {
      const meta = await fetchArchiveMetadata(this.deps.fetchFn, id)
      const info = rankArchiveFiles(id, meta, fmt)
      if (link.kind === 'archive_file' && link.archiveFile && info.files.some((f) => f.name === link.archiveFile)) {
        // A file link preselects exactly that file.
        for (const f of info.files) f.preselected = f.name === link.archiveFile
      }
      return { ok: true, value: info }
    } catch (err) {
      if (err instanceof OfflineError) return { ok: false, error: appError('offline') }
      if (err instanceof AppFailure && err.appError.code === 'not_found') return { ok: false, error: appError('not_found', 'This Internet Archive item wasn’t found.') }
      return { ok: false, error: appError('unknown') }
    }
  }
}
