import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OfflineError, trackedFetch, type FetchFn } from '../net/errors'
import { binDir, toolPaths } from './paths'
import { compareVersions, parseFfmpegVersion } from './versions'
import { isCheckDue, parseSha256Sums, releaseAssetName, YtDlpUpdater } from './ytdlp-updater'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-ytdlp-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const NEW_BINARY = Buffer.from('#!/bin/sh\necho 2027.01.05\n')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** A fake GitHub release feed. */
function feed(opts: { tag?: string; binary?: Buffer; sums?: string } = {}): FetchFn & { calls: string[] } {
  const binary = opts.binary ?? NEW_BINARY
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    if (url === 'https://feed.test/latest') {
      return Response.json({
        tag_name: opts.tag ?? '2027.01.05',
        assets: [
          { name: 'yt-dlp_macos', browser_download_url: 'https://dl.test/yt-dlp_macos' },
          { name: 'yt-dlp.exe', browser_download_url: 'https://dl.test/yt-dlp.exe' },
          { name: 'SHA2-256SUMS', browser_download_url: 'https://dl.test/SHA2-256SUMS' }
        ]
      })
    }
    if (url === 'https://dl.test/SHA2-256SUMS') {
      return new Response(opts.sums ?? `${'0'.repeat(64)}  yt-dlp\n${sha(NEW_BINARY)}  yt-dlp_macos\n${sha(NEW_BINARY)}  yt-dlp.exe\n`)
    }
    if (url.startsWith('https://dl.test/yt-dlp')) return new Response(binary)
    return new Response('nope', { status: 404 })
  }) as FetchFn & { calls: string[] }
  f.calls = calls
  return f
}

function updater(fetchFn: FetchFn, opts: { idle?: () => boolean; version?: string } = {}) {
  const binPath = join(dir, 'appdata', 'yt-dlp')
  const bundledPath = join(dir, 'bundled-yt-dlp')
  writeFileSync(bundledPath, 'bundled')
  const versions = new Map<string, string>([[bundledPath, '2026.12.12']])
  const u = new YtDlpUpdater({
    binPath,
    bundledPath,
    fetchFn,
    platform: 'darwin',
    arch: 'arm64',
    feedUrl: 'https://feed.test/latest',
    idlePollMs: 5,
    idleTimeoutMs: 2000,
    isIdle: opts.idle ?? (() => true),
    getVersion: async (bin) => {
      try {
        const content = readFileSync(bin, 'utf8')
        if (content.includes('2027.01.05')) return '2027.01.05'
        return versions.get(bin) ?? opts.version ?? '2026.12.12'
      } catch {
        return null
      }
    }
  })
  return { u, binPath, bundledPath }
}

describe('YtDlpUpdater', () => {
  it('copies the bundled binary into app data on first run', async () => {
    const { u, binPath } = updater(feed())
    await u.ensureCopy()
    expect(readFileSync(binPath, 'utf8')).toBe('bundled')
    expect(statSync(binPath).mode & 0o111).not.toBe(0)
    writeFileSync(binPath, 'already-updated-copy')
    await u.ensureCopy() // same version: keep the copy
    expect(readFileSync(binPath, 'utf8')).toBe('already-updated-copy')
  })

  it('skips version checks on later launches and refreshes the copy when a newer app bundles a newer yt-dlp', async () => {
    const getVersion = vi.fn(async (bin: string) => (readFileSync(bin, 'utf8').includes('v2') ? '2027.02.01' : '2026.12.12'))
    const binPath = join(dir, 'appdata', 'yt-dlp')
    const bundledPath = join(dir, 'bundled-yt-dlp')
    writeFileSync(bundledPath, 'bundled v1')
    const make = () => new YtDlpUpdater({ binPath, bundledPath, fetchFn: feed(), platform: 'darwin', arch: 'arm64', getVersion, isIdle: () => true, idlePollMs: 5 })
    await make().ensureCopy()
    await make().ensureCopy()
    expect(getVersion).not.toHaveBeenCalled() // first run copies without asking; second run trusts the marker
    writeFileSync(bundledPath, 'bundled v2 (app update)')
    await make().ensureCopy()
    expect(readFileSync(binPath, 'utf8')).toBe('bundled v2 (app update)')
  })

  it('installs a newer release after verifying its SHA-256', async () => {
    const f = feed()
    const { u, binPath } = updater(f)
    await u.ensureCopy()
    expect(await u.check()).toEqual({ status: 'updated', version: '2027.01.05' })
    expect(readFileSync(binPath)).toEqual(NEW_BINARY)
    expect(f.calls).toContain('https://dl.test/yt-dlp_macos')
  })

  it('does nothing when already current', async () => {
    const f = feed({ tag: '2026.12.12' })
    const { u, binPath } = updater(f)
    await u.ensureCopy()
    expect(await u.check()).toEqual({ status: 'current', version: '2026.12.12' })
    expect(readFileSync(binPath, 'utf8')).toBe('bundled')
    expect(f.calls).toEqual(['https://feed.test/latest'])
  })

  it('rejects a binary whose checksum does not match', async () => {
    const { u, binPath } = updater(feed({ binary: Buffer.from('tampered') }))
    await u.ensureCopy()
    expect(await u.check()).toEqual({ status: 'failed', reason: 'checksum mismatch' })
    expect(readFileSync(binPath, 'utf8')).toBe('bundled')
  })

  it('waits for running yt-dlp jobs to finish before swapping', async () => {
    let busy = true
    const { u, binPath } = updater(feed(), { idle: () => !busy })
    await u.ensureCopy().catch(() => undefined)
    busy = false
    await u.ensureCopy()
    busy = true
    const pending = u.check()
    await new Promise((r) => setTimeout(r, 50))
    expect(readFileSync(binPath, 'utf8')).toBe('bundled') // still busy: not swapped yet
    expect(u.updating).toBe(true)
    busy = false
    expect(await pending).toEqual({ status: 'updated', version: '2027.01.05' })
    expect(readFileSync(binPath)).toEqual(NEW_BINARY)
  })

  it('downloads a binary that takes longer than the request timeout (no overall deadline, stall timeout only)', async () => {
    const inner = feed()
    // Serve the binary in small chunks over ~250 ms; the request timeout is 60 ms. Like undici, aborting the
    // request signal errors the body.
    const slow: FetchFn = async (url, init) => {
      if (!url.startsWith('https://dl.test/yt-dlp')) return inner(url, init)
      const signal = init?.signal
      let i = 0
      let timer: NodeJS.Timeout | undefined
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            ctrl.error(signal.reason)
          })
          const tick = () => {
            if (i >= NEW_BINARY.length) return ctrl.close()
            ctrl.enqueue(NEW_BINARY.subarray(i, i + 2))
            i += 2
            timer = setTimeout(tick, 20)
          }
          timer = setTimeout(tick, 20)
        }
      })
      return new Response(body)
    }
    const f = trackedFetch(slow, { reportFailure: () => undefined, reportSuccess: () => undefined }, { headersTimeoutMs: 60, stallTimeoutMs: 500 })
    const { u, binPath } = updater(f)
    await u.ensureCopy()
    expect(await u.check()).toEqual({ status: 'updated', version: '2027.01.05' })
    expect(readFileSync(binPath)).toEqual(NEW_BINARY)
  })

  it('streams the binary to a temp file and hashes it incrementally (never buffers the whole body)', async () => {
    const inner = feed()
    const f: FetchFn = async (url, init) => {
      const res = await inner(url, init)
      if (url.startsWith('https://dl.test/yt-dlp')) {
        Object.defineProperty(res, 'arrayBuffer', { value: () => Promise.reject(new Error('buffered the whole binary')) })
      }
      return res
    }
    const { u, binPath } = updater(f)
    await u.ensureCopy()
    expect(await u.check()).toEqual({ status: 'updated', version: '2027.01.05' })
    expect(readFileSync(binPath)).toEqual(NEW_BINARY)
    expect(existsSync(`${binPath}.new`)).toBe(false)
  })

  it('removes the temp file when the checksum does not match', async () => {
    const { u, binPath } = updater(feed({ binary: Buffer.from('tampered') }))
    await u.ensureCopy()
    expect((await u.check()).status).toBe('failed')
    expect(existsSync(`${binPath}.new`)).toBe(false)
  })

  it('reports offline on connection failures', async () => {
    const { u } = updater(async () => {
      throw new OfflineError()
    })
    expect(await u.check()).toEqual({ status: 'offline' })
  })
})

describe('updater helpers', () => {
  it('picks the release asset per platform', () => {
    expect(releaseAssetName('darwin', 'arm64')).toBe('yt-dlp_macos')
    expect(releaseAssetName('win32', 'x64')).toBe('yt-dlp.exe')
  })
  it('parses SHA2-256SUMS', () => {
    expect(parseSha256Sums(`${'a'.repeat(64)}  yt-dlp.exe\n${'b'.repeat(64)} *yt-dlp_macos`, 'yt-dlp_macos')).toBe('b'.repeat(64))
    expect(parseSha256Sums('garbage', 'yt-dlp_macos')).toBeNull()
  })
  it('limits checks to once per 24 h', () => {
    expect(isCheckDue(null, 0)).toBe(true)
    expect(isCheckDue(0, 23 * 3600_000)).toBe(false)
    expect(isCheckDue(0, 24 * 3600_000)).toBe(true)
  })
  it('compares versions', () => {
    expect(compareVersions('2026.12.12', '2027.01.05')).toBe(-1)
    expect(compareVersions('2026.12.12.1', '2026.12.12')).toBe(1)
    expect(compareVersions('2026.02.01', '2026.2.1')).toBe(0)
  })
  it('parses ffmpeg versions', () => {
    expect(parseFfmpegVersion('ffmpeg version 9.1-https://www.martin-riedl.de Copyright (c) 2000-2026')).toBe('9.1')
    expect(parseFfmpegVersion('ffmpeg version n7.1.1-essentials_build-www.gyan.dev')).toBe('7.1.1')
    expect(parseFfmpegVersion(null)).toBeNull()
  })
  it('resolves binary folders for packaged, dev and override', () => {
    const base = { isPackaged: false, resourcesPath: '/App/Resources', appPath: '/repo', platform: 'darwin' as const, arch: 'arm64', env: {} }
    expect(binDir(base)).toBe(join('/repo', 'resources', 'bin', 'darwin-arm64'))
    expect(binDir({ ...base, isPackaged: true })).toBe(join('/App/Resources', 'bin'))
    expect(binDir({ ...base, env: { MEDIA_SHELF_BIN_DIR: '/custom' } })).toBe('/custom')
    const win = toolPaths('C:\\bin', 'C:\\data', 'win32')
    expect(win.ffmpeg.endsWith('ffmpeg.exe')).toBe(true)
    expect(win.ytDlp).toBe(join('C:\\data', 'bin', 'yt-dlp.exe'))
  })
})
