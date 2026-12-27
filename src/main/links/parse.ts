import type { ParsedLink, ParseLinksResult } from '@shared/types'

// Link parsing for the Paste tab (task 8.1). Pure; never touches the network or the YouTube API.

const YT_ID = /^[A-Za-z0-9_-]{11}$/
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'])
const ARCHIVE_HOSTS = new Set(['archive.org', 'www.archive.org'])

export function watchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`
}

export function playlistUrl(playlistId: string): string {
  return `https://www.youtube.com/playlist?list=${playlistId}`
}

export function archiveItemUrl(id: string): string {
  return `https://archive.org/details/${id}`
}

export function archiveFileUrl(id: string, file: string): string {
  return `https://archive.org/download/${id}/${file.split('/').map(encodeURIComponent).join('/')}`
}

function toUrl(input: string): URL | null {
  let text = input.trim()
  if (!text || /\s/.test(text)) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // Accept bare "youtu.be/..." or "www.youtube.com/..." pastes.
    if (!/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|archive\.org)\//i.test(text)) return null
    text = `https://${text}`
  }
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url
  } catch {
    return null
  }
}

function youtube(input: string, url: URL): ParsedLink | null {
  const host = url.hostname.toLowerCase()
  const list = url.searchParams.get('list')
  const playlistId = list && PLAYLIST_ID.test(list) ? list : undefined
  let videoId: string | undefined

  if (host === 'youtu.be') {
    videoId = url.pathname.split('/')[1]
  } else if (YT_HOSTS.has(host)) {
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] === 'watch') videoId = url.searchParams.get('v') ?? undefined
    else if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v') videoId = parts[1]
    else if (parts[0] === 'playlist') {
      if (!playlistId) return null
      return { input, kind: 'youtube_playlist', url: playlistUrl(playlistId), playlistId }
    } else return null
  } else return null

  if (!videoId || !YT_ID.test(videoId)) return null
  if (playlistId) {
    return { input, kind: 'youtube_video_in_playlist', url: watchUrl(videoId), videoId, playlistId }
  }
  return { input, kind: 'youtube_video', url: watchUrl(videoId), videoId }
}

function archive(input: string, url: URL): ParsedLink | null {
  if (!ARCHIVE_HOSTS.has(url.hostname.toLowerCase())) return null
  const parts = url.pathname.split('/').filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p)
    } catch {
      return p
    }
  })
  const [section, id, ...rest] = parts
  if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) return null
  if (section === 'details') {
    return { input, kind: 'archive_item', url: archiveItemUrl(id), archiveId: id }
  }
  if (section === 'download') {
    if (rest.length === 0) return { input, kind: 'archive_item', url: archiveItemUrl(id), archiveId: id }
    const file = rest.join('/')
    return { input, kind: 'archive_file', url: archiveFileUrl(id, file), archiveId: id, archiveFile: file }
  }
  return null
}

export function parseLink(line: string): ParsedLink | null {
  const input = line.trim()
  const url = toUrl(input)
  if (!url) return null
  return youtube(input, url) ?? archive(input, url)
}

/** Splits pasted text into recognised links and unrecognised lines. Blank lines are dropped; repeated links are kept once. */
export function parseLinks(text: string): ParseLinksResult {
  const recognised: ParsedLink[] = []
  const unrecognised: string[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const link = parseLink(line)
    if (!link) {
      unrecognised.push(line)
      continue
    }
    const key = `${link.kind}|${link.url}|${link.playlistId ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    recognised.push(link)
  }
  return { recognised, unrecognised }
}
