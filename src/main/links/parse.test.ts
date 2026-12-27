import { describe, expect, it } from 'vitest'
import { parseLink, parseLinks } from './parse'

const V = 'dQw4w9WgXcQ'
const PL = 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG'

describe('parseLink', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${V}`, 'youtube_video', V, undefined],
    [`https://youtube.com/watch?v=${V}&t=42s`, 'youtube_video', V, undefined],
    [`http://m.youtube.com/watch?feature=share&v=${V}`, 'youtube_video', V, undefined],
    [`https://music.youtube.com/watch?v=${V}`, 'youtube_video', V, undefined],
    [`www.youtube.com/watch?v=${V}`, 'youtube_video', V, undefined],
    [`https://youtu.be/${V}`, 'youtube_video', V, undefined],
    [`https://youtu.be/${V}?si=abc123`, 'youtube_video', V, undefined],
    [`youtu.be/${V}`, 'youtube_video', V, undefined],
    [`https://www.youtube.com/shorts/${V}`, 'youtube_video', V, undefined],
    [`https://youtube.com/shorts/${V}?feature=share`, 'youtube_video', V, undefined],
    [`https://www.youtube.com/embed/${V}`, 'youtube_video', V, undefined],
    [`https://www.youtube.com/live/${V}`, 'youtube_video', V, undefined],
    [`https://www.youtube.com/watch?v=${V}&list=${PL}&index=3`, 'youtube_video_in_playlist', V, PL],
    [`https://youtu.be/${V}?list=${PL}`, 'youtube_video_in_playlist', V, PL],
    [`https://www.youtube.com/playlist?list=${PL}`, 'youtube_playlist', undefined, PL]
  ])('recognises %s', (input, kind, videoId, playlistId) => {
    const link = parseLink(input)
    expect(link).not.toBeNull()
    expect(link!.kind).toBe(kind)
    expect(link!.videoId).toBe(videoId)
    expect(link!.playlistId).toBe(playlistId)
    if (videoId) expect(link!.url).toBe(`https://www.youtube.com/watch?v=${V}`)
    if (kind === 'youtube_playlist') expect(link!.url).toBe(`https://www.youtube.com/playlist?list=${PL}`)
  })

  it.each([
    ['https://archive.org/details/gd1977-05-08.sbd', 'archive_item', 'gd1977-05-08.sbd', undefined],
    ['https://archive.org/details/night_of_the_living_dead/', 'archive_item', 'night_of_the_living_dead', undefined],
    ['https://www.archive.org/details/OTRR_Dragnet_Singles?tab=about', 'archive_item', 'OTRR_Dragnet_Singles', undefined],
    ['https://archive.org/download/night_of_the_living_dead', 'archive_item', 'night_of_the_living_dead', undefined],
    ['https://archive.org/download/night_of_the_living_dead/night_of_the_living_dead_512kb.mp4', 'archive_file', 'night_of_the_living_dead', 'night_of_the_living_dead_512kb.mp4'],
    ['https://archive.org/download/album01/disc%201/01%20Intro.flac', 'archive_file', 'album01', 'disc 1/01 Intro.flac'],
    ['archive.org/details/album01', 'archive_item', 'album01', undefined]
  ])('recognises archive %s', (input, kind, id, file) => {
    const link = parseLink(input)
    expect(link?.kind).toBe(kind)
    expect(link?.archiveId).toBe(id)
    expect(link?.archiveFile).toBe(file)
  })

  it('builds encoded canonical archive file urls', () => {
    expect(parseLink('https://archive.org/download/album01/disc%201/01%20Intro.flac')!.url).toBe(
      'https://archive.org/download/album01/disc%201/01%20Intro.flac'
    )
  })

  it.each([
    'hello',
    '',
    'https://vimeo.com/123456',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/playlist',
    'https://youtu.be/',
    'https://archive.org/',
    'https://archive.org/search?query=dead',
    'https://evil.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'ftp://archive.org/details/x',
    'javascript:alert(1)',
    'see https://youtu.be/dQw4w9WgXcQ now'
  ])('rejects %j', (input) => {
    expect(parseLink(input)).toBeNull()
  })
})

describe('parseLinks', () => {
  it('splits mixed input and reports unrecognised lines (spec: Mixed input)', () => {
    const r = parseLinks(`https://youtu.be/${V}\r\nhttps://archive.org/details/album01\n\n  hello  \n`)
    expect(r.recognised.map((l) => l.kind)).toEqual(['youtube_video', 'archive_item'])
    expect(r.unrecognised).toEqual(['hello'])
  })

  it('drops repeated links in one paste', () => {
    const r = parseLinks(`https://youtu.be/${V}\nhttps://www.youtube.com/watch?v=${V}`)
    expect(r.recognised).toHaveLength(1)
    expect(r.recognised[0]!.input).toBe(`https://youtu.be/${V}`)
  })
})
