import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createExecutor, probe, type ExecutorEnv } from '../jobs/executors'
import type { ExecContext } from '../jobs/queue'
import { makeJob } from '../jobs/test-helpers'
import { availablePresets } from '../ffmpeg/ffmpeg'
import { run } from '../tools/proc'
import { toolPaths } from '../tools/paths'
import { ytDlpVersion } from '../tools/versions'

// Integration tests with the real bundled binaries. Skipped when the binaries are absent, so `npm test`
// stays green on a fresh checkout. Point MEDIA_SHELF_BIN_DIR at a folder with ffmpeg/ffprobe/yt-dlp/deno.
// YouTube downloads additionally need MEDIA_SHELF_NETWORK_TESTS=1 (they use the internet).

const BIN = process.env['MEDIA_SHELF_BIN_DIR'] ?? resolve(import.meta.dirname, '../../../resources/bin', `${process.platform}-${process.arch}`)
const tools = toolPaths(BIN, BIN, process.platform)
tools.ytDlp = tools.ytDlpBundled
const hasBinaries = [tools.ffmpeg, tools.ffprobe, tools.ytDlpBundled, tools.deno].every((p) => existsSync(p))
const network = process.env['MEDIA_SHELF_NETWORK_TESTS'] === '1'

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-int-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function env(platform: NodeJS.Platform = process.platform): ExecutorEnv {
  return {
    tools,
    platform,
    cacheDir: join(dir, 'cache'),
    fetchFn: fetch,
    requestUpdate: async () => false,
    ytDlpActive: () => undefined
  }
}

function ctx(): ExecContext & { percents: number[] } {
  const percents: number[] = []
  return { signal: new AbortController().signal, progress: (p) => p.percent !== null && percents.push(p.percent), title: () => undefined, percents }
}

async function makeSample(name: string, args: string[]): Promise<string> {
  const out = join(dir, name)
  const r = await run(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, out])
  if (r.code !== 0) throw new Error(r.stderr)
  return out
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')

describe.skipIf(!hasBinaries)('conversions with the real ffmpeg (task 9.1, offline)', () => {
  let video4k: string
  let video480: string
  let videoOdd: string
  let song: string

  beforeAll(async () => {
    const av = (w: number, h: number) => ['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=10:duration=1`, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest']
    video4k = await makeSample('uhd.mov', av(3840, 2160))
    video480 = await makeSample('small.mp4', av(854, 480))
    // Odd width and height: testsrc (not testsrc2, which rounds) in 4:4:4 FFV1 keeps 321x241; yuv420p H.264 can't.
    videoOdd = await makeSample('odd.mkv', ['-f', 'lavfi', '-i', 'testsrc=size=321x241:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-pix_fmt', 'yuv444p', '-c:v', 'ffv1', '-c:a', 'aac', '-shortest'])
    song = await makeSample('song.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'libmp3lame', '-b:a', '128k'])
  }, 60_000)

  async function convert(input: string, preset: 'mp3_320' | 'mp4_compatible' | 'mp4_smaller' | 'extract_audio', output: 'download_folder' | 'next_to_original' = 'download_folder', platform: NodeJS.Platform = process.platform) {
    const out = join(dir, `out-${preset}-${Math.random().toString(36).slice(2)}`)
    mkdirSync(out)
    const destFolder = output === 'next_to_original' ? join(input, '..') : out
    const job = makeJob({ id: `c${Math.random().toString(36).slice(2)}`, kind: 'conversion', input: { type: 'conversion', inputPath: input, preset, output }, options: { destFolder, mp3Bitrate: 320, mp4MaxHeight: 1080 } })
    const c = ctx()
    const result = await createExecutor(env(platform))(job, c)
    return { result, info: (await probe(tools.ffprobe, result.outputPath))!, c }
  }

  it('MP4 smaller turns 4K into 720p H.264/AAC (spec: MP4 smaller from 4K)', async () => {
    const { result, info, c } = await convert(video4k, 'mp4_smaller')
    expect(result.outputPath.endsWith('uhd.mp4')).toBe(true)
    expect(info).toMatchObject({ height: 720, videoCodec: 'h264', audioCodec: 'aac' })
    expect(c.percents.length).toBeGreaterThan(0)
  }, 60_000)

  it('MP4 smaller keeps 480p (spec: MP4 smaller from a small video)', async () => {
    const { info } = await convert(video480, 'mp4_smaller')
    expect(info).toMatchObject({ height: 480, videoCodec: 'h264', audioCodec: 'aac' })
  }, 60_000)

  it('MP4 compatible keeps the source resolution', async () => {
    const { info } = await convert(video480, 'mp4_compatible')
    expect(info).toMatchObject({ height: 480, videoCodec: 'h264', audioCodec: 'aac' })
  }, 60_000)

  it('encodes an odd-sized (321x241) source by rounding to even dimensions, for both MP4 presets and both encoders', async () => {
    expect((await probe(tools.ffprobe, videoOdd))).toMatchObject({ width: 321, height: 241 })
    // win32 = libx264 (rejects odd sizes outright); darwin = VideoToolbox.
    for (const platform of ['win32', 'darwin'] as const) {
      if (platform === 'darwin' && process.platform !== 'darwin') continue
      for (const preset of ['mp4_compatible', 'mp4_smaller'] as const) {
        const { info } = await convert(videoOdd, preset, 'download_folder', platform)
        expect(info).toMatchObject({ width: 320, height: 240, videoCodec: 'h264', audioCodec: 'aac' })
      }
    }
  }, 60_000)

  it('Extract audio writes a 320 kbps MP3', async () => {
    const { info } = await convert(video4k, 'extract_audio')
    expect(info).toMatchObject({ hasVideo: false, audioCodec: 'mp3' })
    expect(info.audioBitrate).toBeGreaterThanOrEqual(310_000)
  }, 60_000)

  it('audio-only files only offer MP3 320 (spec: Extract audio from an audio-only file)', async () => {
    expect(availablePresets((await probe(tools.ffprobe, song))!)).toEqual(['mp3_320'])
  })

  it('same-format conversion next to the original adds a suffix and leaves the original unchanged (spec: Same-format conversion)', async () => {
    const before = sha(song)
    const { result, info } = await convert(song, 'mp3_320', 'next_to_original')
    expect(result.outputPath).toBe(join(dir, 'song (2).mp3'))
    expect(info.audioBitrate).toBeGreaterThanOrEqual(310_000)
    expect(sha(song)).toBe(before)
    expect(readdirSync(dir).filter((n) => n.includes('.part'))).toEqual([])
  }, 60_000)
})

describe.skipIf(!hasBinaries || !network)('Internet Archive downloads (task 8.5, network)', () => {
  const ITEM = 'testmp3testfile' // ~200 KB public test item: one MP3 plus an Ogg derivative

  async function download(file: string | null) {
    const dest = join(dir, `ia-${file ?? 'auto'}`)
    mkdirSync(dest, { recursive: true })
    const job = makeJob({ id: `ia${file ? 'f' : 'a'}`, source: 'archive', format: 'mp3', input: { type: 'archive', archiveId: ITEM, file }, options: { destFolder: dest, mp3Bitrate: 320, mp4MaxHeight: 1080 } })
    const c = ctx()
    const result = await createExecutor(env())(job, c)
    return { result, info: (await probe(tools.ffprobe, result.outputPath))!, dest, c }
  }

  it('downloads the preselected MP3 of an item', async () => {
    const { result, info, dest, c } = await download(null)
    expect(result).toMatchObject({ title: 'Test of MP3 File', format: 'mp3', sourceId: ITEM, thumbnailUrl: `https://archive.org/services/img/${ITEM}` })
    expect(info.audioCodec).toBe('mp3')
    expect(c.percents.at(-1)).toBe(100)
    expect(readdirSync(dest)).toEqual(['Test of MP3 File.mp3'])
  }, 120_000)

  it('converts a non-MP3 file and keeps only the MP3 (spec: FLAC-only item as MP3, same pipeline)', async () => {
    const { info, dest } = await download('mpthreetest.ogg')
    expect(info.audioCodec).toBe('mp3')
    const names = readdirSync(dest)
    expect(names).toHaveLength(1)
    expect(names[0]!.endsWith('.mp3')).toBe(true)
  }, 120_000)
})

describe.skipIf(!hasBinaries || !network)('YouTube downloads with the real yt-dlp (task 8.3, network)', () => {
  const VIDEO = 'jNQXAC9IVRw' // "Me at the zoo", 19 s, public

  async function download(format: 'mp3' | 'mp4', mp4MaxHeight: 1080 | 720 | 480 | 360 = 1080) {
    const dest = join(dir, `yt-${format}-${mp4MaxHeight}`)
    mkdirSync(dest, { recursive: true })
    const job = makeJob({ id: `y${format}${mp4MaxHeight}`, format, input: { type: 'youtube', url: `https://www.youtube.com/watch?v=${VIDEO}`, videoId: VIDEO }, options: { destFolder: dest, mp3Bitrate: 320, mp4MaxHeight } })
    const c = ctx()
    const result = await createExecutor(env())(job, c)
    return { result, info: (await probe(tools.ffprobe, result.outputPath))!, c, dest }
  }

  it('reports the bundled yt-dlp version', async () => {
    expect(await ytDlpVersion(tools.ytDlp)).toMatch(/^\d{4}\.\d{2}\.\d{2}/)
  }, 60_000) // the one-file yt-dlp binary can take several seconds to start

  it('downloads a 320 kbps MP3', async () => {
    const { result, info, c, dest } = await download('mp3')
    expect(result.title).toBe('Me at the zoo')
    expect(result.outputPath).toBe(join(dest, 'Me at the zoo.mp3'))
    expect(info).toMatchObject({ hasVideo: false, audioCodec: 'mp3' })
    expect(info.audioBitrate).toBeGreaterThanOrEqual(310_000)
    expect(c.percents.at(-1)).toBe(100)
    expect(readdirSync(dest)).toEqual(['Me at the zoo.mp3'])
  }, 180_000)

  it('downloads an H.264/AAC MP4 no taller than the chosen maximum', async () => {
    const { info, dest } = await download('mp4', 360)
    expect(info).toMatchObject({ hasVideo: true, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac' })
    expect(info.height).toBeLessThanOrEqual(360)
    expect(readdirSync(dest)).toEqual(['Me at the zoo.mp4'])
  }, 180_000)
})
