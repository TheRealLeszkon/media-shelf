import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'

// media:// handler (task 6.3, design D4). Serves only files recorded in the Library or the thumbnail cache,
// looked up by ID. Raw paths are never accepted. Supports HTTP Range so local playback can seek.

export const MEDIA_SCHEME = 'media'

export const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
}

export interface MediaLookup {
  item(id: string): string | null
  thumb(id: string): string | null
}

export type Range = { start: number; end: number } | 'invalid' | null

/** Parses a single-range `Range` header against a file size. Multi-range requests are served whole (null). */
export function parseRange(header: string | null, size: number): Range {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return header.includes(',') ? null : 'invalid'
  const [, a, b] = m
  if (a === '' && b === '') return 'invalid'
  let start: number
  let end: number
  if (a === '') {
    const suffix = Number(b)
    if (suffix === 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(a)
    end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  }
  if (start >= size || start > end) return 'invalid'
  return { start, end }
}

function notFound(): Response {
  return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
}

function originOf(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const o = new URL(value).origin
    return o === 'null' ? null : o
  } catch {
    return null
  }
}

export interface MediaRequestInitiator {
  /** URL of the frame that made the request (Electron webRequest `details.frame`), if known. */
  frameUrl?: string | null
  /** False when the frame has a parent (an iframe such as the YouTube embed). */
  isTopFrame?: boolean
  /** `details.referrer`, used only when the frame is no longer available. */
  referrer?: string | null
  /** No web contents, no frame and no referrer: a request the main process itself made (net.fetch). */
  fromMainProcess?: boolean
}

/**
 * media:// is only for the app's own page: requests from the YouTube iframe, other origins or unknown initiators
 * are refused. Chromium sends no Referer/Origin header to the protocol handler for media element loads, so this is
 * decided from the webRequest details (requesting frame) instead.
 */
export function isAllowedMediaInitiator(i: MediaRequestInitiator, appOrigins: readonly string[]): boolean {
  if (i.frameUrl) return i.isTopFrame === true && appOrigins.includes(originOf(i.frameUrl) ?? '')
  if (i.fromMainProcess && !i.referrer) return true
  const ref = originOf(i.referrer)
  return ref !== null && appOrigins.includes(ref)
}

export async function handleMediaRequest(request: Request, lookup: MediaLookup): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return notFound()
  }
  const kind = url.hostname
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length !== 1 || (kind !== 'item' && kind !== 'thumb')) return notFound()
  let id: string
  try {
    id = decodeURIComponent(segments[0]!)
  } catch {
    return notFound()
  }
  const path = kind === 'item' ? lookup.item(id) : lookup.thumb(id)
  if (!path) return notFound()

  let size: number
  try {
    const s = await stat(path)
    if (!s.isFile()) return notFound()
    size = s.size
  } catch {
    return notFound()
  }

  const headers = new Headers({
    'Content-Type': MIME[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  })
  const range = parseRange(request.headers.get('range'), size)
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  const start = range?.start ?? 0
  const end = range?.end ?? size - 1
  headers.set('Content-Length', String(size === 0 ? 0 : end - start + 1))
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers })
  const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>
  return new Response(body, { status, headers })
}
