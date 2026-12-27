import { createWriteStream } from 'node:fs'
import { stat, truncate } from 'node:fs/promises'
import { once } from 'node:events'
import type { ArchiveFile, ArchiveItemInfo, MediaFormat } from '@shared/types'
import { AppFailure } from '../errors'
import { archiveFileUrl } from '../links/parse'
import { OfflineError, StallError, type FetchFn } from '../net/errors'

// Internet Archive (task 8.5, design D7): metadata API, file ranking and preselection, and an HTTPS
// download with Range-based resume.

export interface IaFile {
  name: string
  source?: string
  format?: string
  size?: string
  original?: string
  height?: string
  title?: string
}

export interface IaMetadata {
  files?: IaFile[]
  metadata?: { identifier?: string; title?: string | string[]; mediatype?: string }
  is_dark?: boolean
}

type Kind = 'audio' | 'video'

/** Known IA formats: kind, whether it already matches MP3/MP4, and a quality score (higher is better). */
const FORMATS: Record<string, { kind: Kind; mp3?: boolean; mp4?: boolean; score: number }> = {
  '320Kbps MP3': { kind: 'audio', mp3: true, score: 100 },
  'VBR MP3': { kind: 'audio', mp3: true, score: 95 },
  '256Kbps MP3': { kind: 'audio', mp3: true, score: 90 },
  '192Kbps MP3': { kind: 'audio', mp3: true, score: 80 },
  '160Kbps MP3': { kind: 'audio', mp3: true, score: 70 },
  '128Kbps MP3': { kind: 'audio', mp3: true, score: 60 },
  'MP3': { kind: 'audio', mp3: true, score: 60 },
  '96Kbps MP3': { kind: 'audio', mp3: true, score: 40 },
  '64Kbps MP3': { kind: 'audio', mp3: true, score: 30 },
  '32Kbps MP3': { kind: 'audio', mp3: true, score: 10 },
  '24bit Flac': { kind: 'audio', score: 100 },
  'Flac': { kind: 'audio', score: 98 },
  'WAVE': { kind: 'audio', score: 96 },
  'AIFF': { kind: 'audio', score: 95 },
  'Apple Lossless Audio': { kind: 'audio', score: 94 },
  'M4A': { kind: 'audio', score: 70 },
  'AAC': { kind: 'audio', score: 65 },
  'Ogg Vorbis': { kind: 'audio', score: 60 },
  'Opus': { kind: 'audio', score: 60 },
  'h.264 HD': { kind: 'video', mp4: true, score: 100 },
  'h.264': { kind: 'video', mp4: true, score: 90 },
  'h.264 IA': { kind: 'video', mp4: true, score: 85 },
  'MPEG4': { kind: 'video', mp4: true, score: 70 },
  '512Kb MPEG4': { kind: 'video', mp4: true, score: 50 },
  'HiRes MPEG4': { kind: 'video', mp4: true, score: 80 },
  'MPEG2': { kind: 'video', score: 75 },
  'Matroska': { kind: 'video', score: 80 },
  'QuickTime': { kind: 'video', score: 78 },
  'WebM': { kind: 'video', score: 60 },
  'Ogg Video': { kind: 'video', score: 55 },
  'Cinepack': { kind: 'video', score: 40 },
  'DivX': { kind: 'video', score: 45 },
  'AVI': { kind: 'video', score: 45 },
  'Windows Media': { kind: 'video', score: 35 }
}

const EXT: Record<string, { kind: Kind; mp3?: boolean; mp4?: boolean; score: number }> = {
  mp3: { kind: 'audio', mp3: true, score: 55 },
  flac: { kind: 'audio', score: 90 },
  wav: { kind: 'audio', score: 88 },
  aif: { kind: 'audio', score: 87 },
  aiff: { kind: 'audio', score: 87 },
  m4a: { kind: 'audio', score: 65 },
  ogg: { kind: 'audio', score: 55 },
  opus: { kind: 'audio', score: 55 },
  mp4: { kind: 'video', mp4: true, score: 65 },
  m4v: { kind: 'video', mp4: true, score: 60 },
  mkv: { kind: 'video', score: 70 },
  mov: { kind: 'video', score: 68 },
  mpg: { kind: 'video', score: 60 },
  mpeg: { kind: 'video', score: 60 },
  webm: { kind: 'video', score: 55 },
  ogv: { kind: 'video', score: 50 },
  avi: { kind: 'video', score: 40 }
}

function classify(f: IaFile): { kind: Kind; matches: (fmt: MediaFormat) => boolean; score: number } | null {
  if (f.name.includes('/') && /\.thumbs\//.test(f.name)) return null
  const byFormat = f.format ? FORMATS[f.format] : undefined
  const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
  const info = byFormat ?? EXT[ext]
  if (!info) return null
  return { kind: info.kind, matches: (fmt) => (fmt === 'mp3' ? !!info.mp3 : !!info.mp4), score: info.score }
}

export function metadataUrl(id: string): string {
  return `https://archive.org/metadata/${encodeURIComponent(id)}`
}

export function itemTitle(meta: IaMetadata, fallback: string): string {
  const t = meta.metadata?.title
  return (Array.isArray(t) ? t[0] : t) ?? fallback
}

/** Lists audio/video files and preselects the best one per track for the requested format (spec: Album item). */
export function rankArchiveFiles(archiveId: string, meta: IaMetadata, format: MediaFormat): ArchiveItemInfo {
  const media = (meta.files ?? [])
    .map((f) => ({ f, c: classify(f) }))
    .filter((x): x is { f: IaFile; c: NonNullable<ReturnType<typeof classify>> } => x.c !== null)
  const wantKind: Kind = format === 'mp3' ? 'audio' : 'video'
  const matching = media.filter((x) => x.c.matches(format))
  const needsConversion = matching.length === 0

  // Candidates: matching files, or (fallback) the best other files of the wanted kind, or for MP3 any video.
  let candidates = matching
  if (needsConversion) {
    candidates = media.filter((x) => x.c.kind === wantKind)
    if (candidates.length === 0 && format === 'mp3') candidates = media.filter((x) => x.c.kind === 'video')
  }

  // One file per track: derivatives point to their original; the original names its own group.
  const groupOf = (f: IaFile) => f.original ?? f.name
  const best = new Map<string, { f: IaFile; score: number }>()
  for (const { f, c } of candidates) {
    const key = groupOf(f)
    const cur = best.get(key)
    const size = Number(f.size ?? 0)
    if (!cur || c.score > cur.score || (c.score === cur.score && size > Number(cur.f.size ?? 0))) best.set(key, { f, score: c.score })
  }
  const preselected = new Set([...best.values()].map((b) => b.f.name))

  const files: ArchiveFile[] = media.map(({ f, c }) => ({
    name: f.name,
    format: f.format ?? (f.name.split('.').pop()?.toUpperCase() ?? ''),
    sizeBytes: f.size ? Number(f.size) : null,
    kind: c.kind,
    preselected: preselected.has(f.name)
  }))
  files.sort((a, b) => Number(b.preselected) - Number(a.preselected) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  return { archiveId, title: itemTitle(meta, archiveId), files, needsConversion }
}

/** Whether a downloaded file still needs ffmpeg to become the requested format. */
export function fileNeedsConversion(name: string, format: string | undefined, target: MediaFormat): boolean {
  const c = classify({ name, format })
  return !c || !c.matches(target)
}

export async function fetchArchiveMetadata(fetchFn: FetchFn, id: string): Promise<IaMetadata> {
  const res = await fetchFn(metadataUrl(id), { headers: { Accept: 'application/json' } })
  if (!res.ok) throw AppFailure.of(res.status === 404 ? 'not_found' : 'unknown')
  const meta = (await res.json()) as IaMetadata
  // The metadata API answers {} for unknown identifiers.
  if (!meta || !meta.metadata || meta.is_dark) throw AppFailure.of('not_found')
  return meta
}

export interface DownloadProgress {
  downloadedBytes: number
  totalBytes: number | null
  speedBps: number | null
  etaSec: number | null
  percent: number | null
}

/** Rolling-window speed estimate, so speed and ETA update smoothly at least once per second. */
export class SpeedMeter {
  private samples: Array<{ t: number; bytes: number }> = []
  constructor(private readonly windowMs = 3000) {}
  add(t: number, totalBytes: number): number | null {
    this.samples.push({ t, bytes: totalBytes })
    while (this.samples.length > 2 && t - this.samples[0]!.t > this.windowMs) this.samples.shift()
    const first = this.samples[0]!
    const dt = (t - first.t) / 1000
    return dt > 0.2 ? (totalBytes - first.bytes) / dt : null
  }
}

/**
 * Downloads `url` into `dest`, resuming from an existing partial file with an HTTP Range request.
 * A server that ignores Range (200) restarts the file from scratch.
 */
export async function downloadWithResume(
  fetchFn: FetchFn,
  url: string,
  dest: string,
  opts: { signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void; now?: () => number } = {}
): Promise<{ bytes: number }> {
  const now = opts.now ?? Date.now
  let existing = 0
  try {
    existing = (await stat(dest)).size
  } catch {
    existing = 0
  }
  const headers: Record<string, string> = {}
  if (existing > 0) headers['Range'] = `bytes=${existing}-`
  const res = await fetchFn(url, { headers, signal: opts.signal, redirect: 'follow' })
  if (res.status === 416 && existing > 0) {
    // Already complete.
    await res.body?.cancel()
    return { bytes: existing }
  }
  if (res.status === 404) throw AppFailure.of('not_found', 'This Internet Archive file no longer exists.')
  if (!res.ok || !res.body) throw AppFailure.of('unknown', `The Internet Archive download failed (HTTP ${res.status}).`)

  let offset = 0
  let total: number | null = null
  if (res.status === 206) {
    offset = existing
    const m = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')
    total = m ? Number(m[1]) : null
  } else {
    await truncate(dest).catch(() => undefined)
    const len = Number(res.headers.get('content-length'))
    total = Number.isFinite(len) && len > 0 ? len : null
  }

  const out = createWriteStream(dest, { flags: offset > 0 ? 'a' : 'w' })
  const meter = new SpeedMeter()
  let received = offset
  let lastEmit = 0
  const emit = (force = false) => {
    const t = now()
    const speed = meter.add(t, received)
    if (!force && t - lastEmit < 250) return
    lastEmit = t
    const eta = speed && total ? Math.max(0, (total - received) / speed) : null
    opts.onProgress?.({ downloadedBytes: received, totalBytes: total, speedBps: speed, etaSec: eta, percent: total ? Math.min(100, (received / total) * 100) : null })
  }
  try {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (!out.write(value)) await once(out, 'drain')
      emit()
    }
    emit(true)
  } catch (err) {
    out.destroy()
    if (opts.signal?.aborted) throw err
    // A stall is not proof of being offline: the queue asks main to probe, then resumes with a Range request.
    if (err instanceof StallError) throw err
    throw new OfflineError(err)
  }
  out.end()
  await once(out, 'close')
  if (total !== null && received < total) throw new OfflineError(new Error('connection closed early'))
  return { bytes: received }
}

export { archiveFileUrl }
