import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MESSAGES } from '../errors'
import { buildDownloadArgs, buildPlaylistArgs, mapYtDlpError, parseLine, parsePlaylistJson } from './ytdlp'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf8')

const base = {
  url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
  mp3Bitrate: 320 as const,
  mp4MaxHeight: 1080 as const,
  destDir: '/Downloads',
  jobId: 'job1',
  ffmpegPath: '/app/bin/ffmpeg',
  denoPath: '/app/bin/deno'
}

describe('buildDownloadArgs', () => {
  it('builds MP3 args with the chosen bitrate and explicit tool paths', () => {
    const args = buildDownloadArgs({ ...base, format: 'mp3' })
    expect(args).toEqual(expect.arrayContaining(['--ignore-config', '--no-playlist', '--continue', '-x', '--audio-format', 'mp3', '--audio-quality', '320K']))
    expect(args[args.indexOf('--ffmpeg-location') + 1]).toBe('/app/bin')
    expect(args[args.indexOf('--js-runtimes') + 1]).toBe('deno:/app/bin/deno')
    expect(args[args.indexOf('-o') + 1]).toBe(join('/Downloads', 'ms-job1.part.%(ext)s'))
    expect(args.slice(-2)).toEqual(['--', base.url])
    expect(buildDownloadArgs({ ...base, format: 'mp3', mp3Bitrate: 192 })).toContain('192K')
  })

  it('builds MP4 args preferring H.264 + AAC up to the max height', () => {
    const args = buildDownloadArgs({ ...base, format: 'mp4', mp4MaxHeight: 720 })
    const f = args[args.indexOf('-f') + 1]!
    expect(f.split('/')[0]).toBe('bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]')
    expect(args).toEqual(expect.arrayContaining(['--merge-output-format', 'mp4', '-S', 'res:720']))
    expect(args).not.toContain('-x')
  })

  it('builds flat playlist args', () => {
    const args = buildPlaylistArgs('https://www.youtube.com/playlist?list=PL1', '/b/ffmpeg', '/b/deno')
    expect(args).toEqual(expect.arrayContaining(['--yes-playlist', '--flat-playlist', '-J']))
    expect(args).not.toContain('--no-playlist')
  })
})

describe('parseLine', () => {
  it('parses recorded progress, info and file lines', () => {
    expect(parseLine('[ms-progress] 64512 252182 NA 5516696.698091665 0')).toEqual({
      type: 'progress',
      progress: { downloadedBytes: 64512, totalBytes: 252182, speedBps: 5516696.698091665, etaSec: 0, percent: (64512 / 252182) * 100 }
    })
    expect(parseLine('[ms-progress] 1024 NA 500000 NA NA')).toMatchObject({ progress: { totalBytes: 500000, speedBps: null, etaSec: null } })
    expect(parseLine('[ms-progress] NA NA NA NA NA')).toMatchObject({ progress: { percent: null } })
    expect(parseLine('[ms-info] {"id": "jNQXAC9IVRw", "title": "Me at the zoo", "thumbnail": "https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg"}')).toEqual({
      type: 'info',
      id: 'jNQXAC9IVRw',
      title: 'Me at the zoo',
      thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg'
    })
    expect(parseLine('[ms-file] /Downloads/ms-job1.part.mp3')).toEqual({ type: 'file', path: '/Downloads/ms-job1.part.mp3' })
    expect(parseLine('[youtube] jNQXAC9IVRw: Downloading webpage')).toBeNull()
  })
})

describe('mapYtDlpError (recorded yt-dlp output)', () => {
  it.each([
    ['unavailable.stderr.txt', 'video_unavailable', false],
    ['private.stderr.txt', 'video_unavailable', false],
    ['removed.stderr.txt', 'video_unavailable', false],
    ['age-restricted.stderr.txt', 'age_restricted', false],
    ['members-only.stderr.txt', 'members_only', false],
    ['connection-refused.stderr.txt', 'offline', false],
    ['dns-failure.stderr.txt', 'offline', false],
    ['download-interrupted.stderr.txt', 'offline', false],
    ['folder-missing.stderr.txt', 'folder_unavailable', false],
    ['disk-full.stderr.txt', 'folder_unavailable', false],
    ['nsig-outdated.stderr.txt', 'downloader_outdated', true],
    ['unknown.stderr.txt', 'unknown', false]
  ])('%s -> %s', (file, code, outdated) => {
    expect(mapYtDlpError(fixture(file))).toEqual({ code, outdated })
  })

  it('uses the spec wording for private and age-restricted videos', () => {
    expect(MESSAGES[mapYtDlpError(fixture('private.stderr.txt')).code]).toBe('This video isn’t available for download.')
    expect(MESSAGES[mapYtDlpError(fixture('age-restricted.stderr.txt')).code]).toMatch(/age-restricted videos can’t be downloaded without signing in/i)
    expect(MESSAGES.folder_unavailable).not.toBe(MESSAGES.offline)
  })
})

describe('parsePlaylistJson', () => {
  it('extracts entries and count', () => {
    const p = parsePlaylistJson(
      JSON.stringify({ id: 'PL1', title: 'Mix', playlist_count: 3, entries: [{ id: 'aaaaaaaaaaa', title: 'One' }, null, { id: 'bbbbbbbbbbb' }, { id: 'bad' }] })
    )
    expect(p).toEqual({ title: 'Mix', count: 2, entries: [{ videoId: 'aaaaaaaaaaa', title: 'One' }, { videoId: 'bbbbbbbbbbb', title: 'bbbbbbbbbbb' }] })
    expect(parsePlaylistJson('nope')).toBeNull()
  })
})
