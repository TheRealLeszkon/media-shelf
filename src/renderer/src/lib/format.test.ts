import { describe, expect, it } from 'vitest'
import { dayLabel, formatBytes, formatDuration, formatEta, formatSpeed } from './format'
import { isTextField } from './dom'
import { parseLinks } from '../../../main/links/parse'
import { mockParseLinks } from '../mocks/mockApi'

describe('format helpers', () => {
  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(75)).toBe('1:15')
    expect(formatDuration(3723)).toBe('1:02:03')
    expect(formatDuration(null)).toBe('')
  })

  it('formats sizes, speeds and time left', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2_500_000)).toBe('2.5 MB')
    expect(formatBytes(150_000_000)).toBe('150 MB')
    expect(formatSpeed(1_200_000)).toBe('1.2 MB/s')
    expect(formatEta(12.2)).toBe('13 s left')
    expect(formatEta(75)).toBe('1:15 left')
    expect(formatEta(null)).toBe('')
  })

  it('labels days as Today, Yesterday, then dates', () => {
    const now = new Date(2026, 11, 27, 12).getTime()
    expect(dayLabel(new Date(2026, 11, 27, 0, 5).getTime(), now)).toBe('Today')
    expect(dayLabel(new Date(2026, 11, 26, 23, 59).getTime(), now)).toBe('Yesterday')
    expect(dayLabel(new Date(2026, 11, 20).getTime(), now)).toMatch(/20/)
  })
})

describe('isTextField', () => {
  it('treats inputs, textareas and contenteditable as text fields, not buttons or checkboxes', () => {
    const make = (html: string) => {
      const d = document.createElement('div')
      d.innerHTML = html
      return d.firstElementChild!
    }
    expect(isTextField(make('<input type="search">'))).toBe(true)
    expect(isTextField(make('<input>'))).toBe(true)
    expect(isTextField(make('<textarea></textarea>'))).toBe(true)
    expect(isTextField(make('<input type="checkbox">'))).toBe(false)
    expect(isTextField(make('<button></button>'))).toBe(false)
    expect(isTextField(null)).toBe(false)
  })
})

describe('mock link parser', () => {
  // Shared table: the mock must recognise links exactly like the main process (src/main/links/parse.ts).
  const TABLE = [
    'https://youtu.be/abcdefghijk',
    'https://www.youtube.com/watch?v=abcdefghijk&list=PL1',
    'https://www.youtube.com/playlist?list=PL2',
    'https://www.youtube.com/shorts/abcdefghijk',
    'https://m.youtube.com/watch?v=abcdefghijk',
    'www.youtube.com/watch?v=abcdefghijk',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/playlist',
    'https://archive.org/details/item',
    'https://archive.org/details/item/file.mp3',
    'https://archive.org/download/item/disc%201/01%20Song.flac',
    'https://archive.org/download/item',
    'https://example.com/watch?v=abcdefghijk',
    'ftp://archive.org/details/item',
    '',
    'hello',
    'https://youtu.be/abcdefghijk'
  ].join('\n')

  it('matches the main-process parser on a shared table', () => {
    expect(mockParseLinks(TABLE)).toEqual(parseLinks(TABLE))
  })

  it('recognises the forms the UI tests rely on', () => {
    const r = mockParseLinks(
      ['https://youtu.be/abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk&list=PL1', 'https://www.youtube.com/playlist?list=PL2', 'https://www.youtube.com/shorts/bcdefghijkl', 'https://archive.org/details/item', 'https://archive.org/download/item/file.mp3', '', 'hello'].join('\n')
    )
    expect(r.recognised.map((l) => l.kind)).toEqual(['youtube_video', 'youtube_video_in_playlist', 'youtube_playlist', 'youtube_video', 'archive_item', 'archive_file'])
    expect(r.unrecognised).toEqual(['hello'])
  })
})
