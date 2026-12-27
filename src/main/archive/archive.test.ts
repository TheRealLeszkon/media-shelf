import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppFailure } from '../errors'
import { OfflineError } from '../net/errors'
import { downloadWithResume, fetchArchiveMetadata, fileNeedsConversion, rankArchiveFiles, type IaMetadata } from './archive'

const fx = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf8')) as IaMetadata
const pre = (info: ReturnType<typeof rankArchiveFiles>) => info.files.filter((f) => f.preselected).map((f) => f.name)

describe('rankArchiveFiles (recorded metadata)', () => {
  it('preselects the best MP3 per track and not the FLAC files (spec: Album item)', () => {
    const info = rankArchiveFiles('jazzalbum1958', fx('album-mp3-flac.json'), 'mp3')
    expect(info.title).toBe('Blue Sessions (1958)')
    expect(info.needsConversion).toBe(false)
    expect(pre(info)).toEqual(['01 - Blue Morning.mp3', '02 - Night Walk.mp3'])
    // Lists audio files only (no images, metadata, spectrograms).
    expect(info.files.map((f) => f.name).sort()).toEqual(
      ['01 - Blue Morning.flac', '01 - Blue Morning.mp3', '01 - Blue Morning.ogg', '01 - Blue Morning_64kb.mp3', '02 - Night Walk.flac', '02 - Night Walk.mp3', '02 - Night Walk.ogg'].sort()
    )
    expect(info.files.find((f) => f.name === '01 - Blue Morning.flac')).toMatchObject({ preselected: false, kind: 'audio', format: 'Flac', sizeBytes: 31457280 })
  })

  it('falls back to the best audio file when no MP3 exists (spec: FLAC-only item as MP3)', () => {
    const info = rankArchiveFiles('lecture-flac-only', fx('flac-only.json'), 'mp3')
    expect(info.needsConversion).toBe(true)
    expect(pre(info)).toEqual(['lecture.flac'])
  })

  it('preselects the best H.264 MP4 of a movie', () => {
    const info = rankArchiveFiles('night_of_the_living_dead', fx('movie.json'), 'mp4')
    expect(info.needsConversion).toBe(false)
    expect(pre(info)).toEqual(['night_of_the_living_dead.mp4'])
    expect(info.files.every((f) => f.kind === 'video')).toBe(true)
    expect(info.files.some((f) => f.name.includes('.thumbs/'))).toBe(false)
  })

  it('extracts audio from video when an item has no audio and MP3 is requested', () => {
    const info = rankArchiveFiles('night_of_the_living_dead', fx('movie.json'), 'mp3')
    expect(info.needsConversion).toBe(true)
    // One file per original: the H.264 derivative outranks the Cinepack AVI it came from.
    expect(pre(info)).toEqual(['night_of_the_living_dead.mp4'])
  })

  it('converts the best non-MP4 video when no MP4 exists', () => {
    const info = rankArchiveFiles('ogvclip', fx('video-ogv-only.json'), 'mp4')
    expect(info.title).toBe('Open Clip')
    expect(info.needsConversion).toBe(true)
    expect(pre(info)).toEqual(['clip.webm'])
  })

  it('knows which files need conversion', () => {
    expect(fileNeedsConversion('a.flac', 'Flac', 'mp3')).toBe(true)
    expect(fileNeedsConversion('a.mp3', 'VBR MP3', 'mp3')).toBe(false)
    expect(fileNeedsConversion('a.mp4', 'h.264', 'mp4')).toBe(false)
    expect(fileNeedsConversion('a.mp4', undefined, 'mp3')).toBe(true)
  })
})

describe('fetchArchiveMetadata', () => {
  it('maps unknown items and HTTP errors', async () => {
    await expect(fetchArchiveMetadata(async () => Response.json({}), 'nope')).rejects.toMatchObject({ appError: { code: 'not_found' } })
    await expect(fetchArchiveMetadata(async () => new Response('', { status: 503 }), 'x')).rejects.toBeInstanceOf(AppFailure)
    const meta = await fetchArchiveMetadata(async (url) => {
      expect(url).toBe('https://archive.org/metadata/jazzalbum1958')
      return Response.json(fx('album-mp3-flac.json'))
    }, 'jazzalbum1958')
    expect(meta.files).toHaveLength(12)
  })
})

describe('downloadWithResume', () => {
  const content = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 31) % 256))
  let server: Server
  let base: string
  let dir: string
  let ignoreRange = false
  let dropAfter: number | null = null
  const ranges: Array<string | undefined> = []

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ms-ia-'))
    server = createServer((req, res) => {
      ranges.push(req.headers.range)
      const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
      if (m && !ignoreRange) {
        const start = Number(m[1])
        if (start >= content.length) {
          res.writeHead(416, { 'Content-Range': `bytes */${content.length}` }).end()
          return
        }
        res.writeHead(206, { 'Content-Range': `bytes ${start}-${content.length - 1}/${content.length}`, 'Content-Length': content.length - start })
        res.end(content.subarray(start))
        return
      }
      res.writeHead(200, { 'Content-Length': content.length })
      if (dropAfter !== null) {
        res.write(content.subarray(0, dropAfter))
        setTimeout(() => res.destroy(), 20)
        return
      }
      res.end(content)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('downloads and reports progress', async () => {
    const dest = join(dir, 'a.part')
    const seen: number[] = []
    const r = await downloadWithResume(fetch, `${base}/file`, dest, { onProgress: (p) => p.percent !== null && seen.push(p.percent) })
    expect(r.bytes).toBe(content.length)
    expect(readFileSync(dest)).toEqual(content)
    expect(seen.at(-1)).toBe(100)
  })

  it('resumes a partial file with a Range request', async () => {
    const dest = join(dir, 'b.part')
    writeFileSync(dest, content.subarray(0, 80_000))
    ranges.length = 0
    const r = await downloadWithResume(fetch, `${base}/file`, dest)
    expect(ranges).toEqual(['bytes=80000-'])
    expect(r.bytes).toBe(content.length)
    expect(readFileSync(dest)).toEqual(content)
  })

  it('treats 416 on a complete partial file as done', async () => {
    const dest = join(dir, 'c.part')
    writeFileSync(dest, content)
    expect((await downloadWithResume(fetch, `${base}/file`, dest)).bytes).toBe(content.length)
  })

  it('restarts when the server ignores Range', async () => {
    const dest = join(dir, 'd.part')
    writeFileSync(dest, Buffer.from('garbage-prefix'))
    ignoreRange = true
    try {
      await downloadWithResume(fetch, `${base}/file`, dest)
    } finally {
      ignoreRange = false
    }
    expect(readFileSync(dest)).toEqual(content)
  })

  it('reports a dropped connection as offline and keeps the partial data for resume', async () => {
    const dest = join(dir, 'e.part')
    dropAfter = 50_000
    await expect(downloadWithResume(fetch, `${base}/file`, dest)).rejects.toBeInstanceOf(OfflineError)
    dropAfter = null
    const partial = readFileSync(dest).length
    expect(partial).toBeGreaterThan(0)
    ranges.length = 0
    await downloadWithResume(fetch, `${base}/file`, dest)
    expect(ranges).toEqual([`bytes=${partial}-`])
    expect(readFileSync(dest)).toEqual(content)
  })
})
