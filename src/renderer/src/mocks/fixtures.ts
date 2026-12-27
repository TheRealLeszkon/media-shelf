// Deterministic fixture generators for the mock API, tests and the browser preview.
import type { HistoryEntry, LibraryItem, SearchResult, Settings, ToolInfo } from '@shared/types'

const DAY = 86_400_000

export const DEFAULT_SETTINGS: Settings = {
  apiKeyStatus: 'valid',
  downloadFolder: '/Users/me/Downloads',
  defaultFormat: 'mp3',
  mp3Bitrate: 320,
  mp4MaxHeight: 1080,
  historyPaused: false,
  conversionOutput: 'download_folder'
}

export const DEFAULT_TOOLS: ToolInfo = {
  ytDlpVersion: '2026.12.01',
  ffmpegVersion: '7.1',
  ytDlpUpdatedAt: Date.UTC(2026, 11, 20, 9, 30),
  ytDlpCheckedAt: Date.UTC(2026, 11, 27, 8, 0),
  updateInProgress: false
}

const WORDS = ['lofi', 'beats', 'night', 'drive', 'piano', 'rain', 'study', 'jazz', 'summer', 'ocean', 'live', 'session', 'acoustic', 'mix', 'chill', 'focus']

function title(i: number): string {
  const a = WORDS[i % WORDS.length]!
  const b = WORDS[(i * 7 + 3) % WORDS.length]!
  const c = WORDS[(i * 13 + 5) % WORDS.length]!
  return `${a[0]!.toUpperCase()}${a.slice(1)} ${b} ${c} #${i + 1}`
}

export function makeSearchResults(query: string, count = 12): SearchResult[] {
  return Array.from({ length: count }, (_, i) => ({
    videoId: `vid${String(i).padStart(8, '0')}`.slice(0, 11),
    title: `${query} – result ${i + 1}`,
    channelTitle: `Channel ${(i % 5) + 1}`,
    durationSec: 60 + i * 37,
    thumbnailUrl: `https://i.ytimg.com/vi/vid${i}/mqdefault.jpg`,
    publishedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString()
  }))
}

export function makeLibraryItems(count: number, now = Date.now()): LibraryItem[] {
  return Array.from({ length: count }, (_, i) => {
    const kind = i % 3 === 0 ? 'video' : 'audio'
    const source = i % 5 === 0 ? 'local' : i % 4 === 0 ? 'archive' : 'youtube'
    const format = kind === 'video' ? 'mp4' : 'mp3'
    const t = title(i)
    return {
      id: `lib-${i}`,
      title: t,
      path: `/Users/me/Downloads/${t}.${format}`,
      source,
      format,
      kind,
      sizeBytes: 3_000_000 + ((i * 7919) % 90_000_000),
      createdAt: now - i * 3_600_000,
      missing: false,
      thumbnailId: i % 7 === 0 ? null : `thumb-${i}`,
      sourceId: source === 'local' ? null : `src${i}`
    } satisfies LibraryItem
  })
}

export function makeHistoryEntries(count: number, now = Date.now()): HistoryEntry[] {
  return Array.from({ length: count }, (_, i) => {
    const createdAt = now - i * (DAY / 8)
    const t = title(i)
    const kind = i % 5
    const payload: HistoryEntry['payload'] =
      kind === 0
        ? { type: 'search', query: t.toLowerCase() }
        : kind === 1
          ? { type: 'play', media: 'youtube', videoId: `vid${i}`, title: t }
          : kind === 2
            ? { type: 'download', title: t, format: i % 2 ? 'mp3' : 'mp4', libraryItemId: `lib-${i}` }
            : kind === 3
              ? { type: 'conversion', title: t, preset: 'mp3_320', libraryItemId: `lib-${i}` }
              : {
                  type: 'failure',
                  title: t,
                  jobKind: 'download',
                  error: { code: 'video_unavailable', message: "This video isn't available for download" },
                  retry: {
                    download: {
                      link: { input: `https://youtu.be/vid${i}`, kind: 'youtube_video', url: `https://www.youtube.com/watch?v=vid${i}`, videoId: `vid${i}` },
                      format: 'mp3'
                    }
                  }
                }
    return { id: `h-${i}`, createdAt, thumbnailId: kind === 0 ? null : `thumb-h-${i}`, payload }
  })
}
