import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  SUPPORTED_PLATFORMS,
  artifactUpToDate,
  assertSha256,
  currentPlatformKey,
  matchArchiveEntry,
  parseArgs,
  resolveTargetPath,
  selectPlatforms,
  sha256Buffer,
  sha256File,
  sha256Matches
} from './fetch-binaries.mjs'

// sha256("hello")
const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'

describe('sha256 verification', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fetch-binaries-test-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('hashes buffers and files identically', async () => {
    const file = join(dir, 'hello.txt')
    await writeFile(file, 'hello')
    expect(sha256Buffer(Buffer.from('hello'))).toBe(HELLO)
    expect(await sha256File(file)).toBe(HELLO)
  })

  it('compares case-insensitively', () => {
    expect(sha256Matches(HELLO, HELLO.toUpperCase())).toBe(true)
    expect(sha256Matches(HELLO.replace(/^2/, '3'), HELLO)).toBe(false)
    expect(sha256Matches(null, HELLO)).toBe(false)
  })

  it('rejects malformed expected hashes', () => {
    expect(() => sha256Matches(HELLO, 'abc')).toThrow(/Invalid expected/)
    expect(() => sha256Matches(HELLO, null)).toThrow(/Invalid expected/)
  })

  it('assertSha256 throws with a useful message on mismatch', () => {
    expect(() => assertSha256(HELLO, HELLO, 'x')).not.toThrow()
    expect(() => assertSha256('0'.repeat(64), HELLO, 'yt-dlp.exe')).toThrow(/mismatch for yt-dlp\.exe/)
  })
})

describe('platform selection', () => {
  it('maps supported hosts', () => {
    expect(currentPlatformKey('darwin', 'arm64')).toBe('darwin-arm64')
    expect(currentPlatformKey('win32', 'x64')).toBe('win32-x64')
  })

  it('rejects unsupported hosts', () => {
    expect(() => currentPlatformKey('linux', 'x64')).toThrow(/Unsupported host/)
    expect(() => currentPlatformKey('darwin', 'x64')).toThrow(/Unsupported host/)
  })

  it('defaults to the host, expands all, validates explicit values', () => {
    expect(selectPlatforms(undefined, ['win32', 'x64'])).toEqual(['win32-x64'])
    expect(selectPlatforms('all')).toEqual(SUPPORTED_PLATFORMS)
    expect(selectPlatforms('darwin-arm64')).toEqual(['darwin-arm64'])
    expect(() => selectPlatforms('linux-x64')).toThrow(/Unknown platform/)
  })

  it('parses CLI arguments', () => {
    expect(parseArgs([])).toEqual({ platform: undefined, updateLock: false })
    expect(parseArgs(['--platform', 'win32-x64'])).toEqual({ platform: 'win32-x64', updateLock: false })
    expect(parseArgs(['--platform=all', '--update-lock'])).toEqual({ platform: 'all', updateLock: true })
    expect(() => parseArgs(['--platform'])).toThrow(/requires a value/)
    expect(() => parseArgs(['--bogus'])).toThrow(/Unknown argument/)
  })
})

describe('target path resolution', () => {
  const root = resolve('/tmp/bin-root')

  it('places files under resources/bin/<platform>', () => {
    expect(resolveTargetPath(root, 'darwin-arm64', 'ffmpeg')).toBe(join(root, 'darwin-arm64', 'ffmpeg'))
    expect(resolveTargetPath(root, 'win32-x64', 'yt-dlp.exe')).toBe(join(root, 'win32-x64', 'yt-dlp.exe'))
  })

  it('rejects traversal, empty names and unknown platforms', () => {
    expect(() => resolveTargetPath(root, 'win32-x64', `..${sep}evil.exe`)).toThrow(/Invalid target/)
    expect(() => resolveTargetPath(root, 'win32-x64', '')).toThrow(/Invalid target/)
    expect(() => resolveTargetPath(root, 'linux-x64', 'ffmpeg')).toThrow(/Unknown platform/)
  })
})

describe('archive entry matching', () => {
  const btbn = ['ffmpeg-n9.1-win64-gpl-shared/bin/ffmpeg.exe', 'ffmpeg-n9.1-win64-gpl-shared/bin/ffprobe.exe', 'ffmpeg-n9.1-win64-gpl-shared/doc/ffmpeg.html']

  it('matches exact root entries', () => {
    expect(matchArchiveEntry(['deno'], 'deno')).toBe('deno')
  })

  it('matches entries under one top-level folder', () => {
    expect(matchArchiveEntry(btbn, 'bin/ffmpeg.exe')).toBe(btbn[0])
  })

  it('throws when missing or ambiguous', () => {
    expect(() => matchArchiveEntry(btbn, 'bin/ffplay.exe')).toThrow(/not found/)
    expect(() => matchArchiveEntry(['a/bin/x', 'b/bin/x'], 'bin/x')).toThrow(/Ambiguous/)
  })
})

describe('skip logic and lock file', () => {
  const artifact = { files: [{ to: 'a', sha256: HELLO }, { to: 'b', sha256: HELLO }] }

  it('skips only when every file matches', () => {
    expect(artifactUpToDate(artifact, { a: HELLO, b: HELLO.toUpperCase() })).toBe(true)
    expect(artifactUpToDate(artifact, { a: HELLO, b: null })).toBe(false)
    expect(artifactUpToDate(artifact, { a: HELLO, b: '0'.repeat(64) })).toBe(false)
    expect(artifactUpToDate({ files: [{ to: 'a', sha256: null }] }, { a: HELLO })).toBe(false)
  })

  it('pins every expected tool with full hashes and no "latest" URLs', async () => {
    const lock = JSON.parse(await readFile(new URL('./binaries.lock.json', import.meta.url), 'utf8'))
    const expected: Record<string, string[]> = {
      'darwin-arm64': ['ffmpeg', 'ffprobe', 'yt-dlp', 'deno'],
      'win32-x64': ['ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe', 'deno.exe']
    }
    for (const platform of SUPPORTED_PLATFORMS) {
      const artifacts = lock.platforms[platform] as Array<{ url: string; sha256: string; files: Array<{ to: string; sha256: string }> }>
      const outputs = artifacts.flatMap((a) => a.files.map((f) => f.to))
      for (const name of expected[platform]!) expect(outputs).toContain(name)
      for (const a of artifacts) {
        expect(a.url).toMatch(/^https:\/\//)
        expect(a.url).not.toMatch(/latest/i)
        expect(a.sha256).toMatch(/^[0-9a-f]{64}$/)
        for (const f of a.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      }
    }
  })
})
