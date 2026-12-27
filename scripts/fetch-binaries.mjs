#!/usr/bin/env node
// Fetches the pinned ffmpeg/ffprobe, yt-dlp and Deno binaries listed in
// scripts/binaries.lock.json into resources/bin/<platform>-<arch>/, verifying
// SHA-256 of every downloaded archive and every extracted file.
//
//   node scripts/fetch-binaries.mjs                       # current platform
//   node scripts/fetch-binaries.mjs --platform win32-x64  # darwin-arm64 | win32-x64 | all
//   node scripts/fetch-binaries.mjs --update-lock         # fill null file hashes in the lock
//
// No npm dependencies: uses fetch, node:crypto and the system unzip/tar.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const SUPPORTED_PLATFORMS = ['darwin-arm64', 'win32-x64']

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_LOCK_PATH = join(SCRIPT_DIR, 'binaries.lock.json')
export const DEFAULT_BIN_ROOT = resolve(SCRIPT_DIR, '..', 'resources', 'bin')

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested)
// ---------------------------------------------------------------------------

/** Maps Node's process.platform/arch to a supported key, or throws. */
export function currentPlatformKey(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  if (!SUPPORTED_PLATFORMS.includes(key)) {
    throw new Error(`Unsupported host platform ${key}; pass --platform ${SUPPORTED_PLATFORMS.join('|')}|all`)
  }
  return key
}

/** Resolves the --platform value into a list of platform keys. */
export function selectPlatforms(requested, host) {
  if (requested == null) return [currentPlatformKey(...(host ?? []))]
  if (requested === 'all') return [...SUPPORTED_PLATFORMS]
  if (!SUPPORTED_PLATFORMS.includes(requested)) {
    throw new Error(`Unknown platform "${requested}"; expected ${SUPPORTED_PLATFORMS.join('|')}|all`)
  }
  return [requested]
}

export function parseArgs(argv) {
  const opts = { platform: undefined, updateLock: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--platform') {
      const value = argv[++i]
      if (!value) throw new Error('--platform requires a value')
      opts.platform = value
    } else if (arg.startsWith('--platform=')) {
      opts.platform = arg.slice('--platform='.length)
    } else if (arg === '--update-lock') {
      opts.updateLock = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

/** Destination path of a bundled file; rejects names that escape the platform dir. */
export function resolveTargetPath(binRoot, platformKey, fileName) {
  if (!SUPPORTED_PLATFORMS.includes(platformKey)) throw new Error(`Unknown platform "${platformKey}"`)
  const dir = resolve(binRoot, platformKey)
  const target = resolve(dir, fileName)
  if (!fileName || target === dir || !target.startsWith(dir + sep)) {
    throw new Error(`Invalid target file name "${fileName}"`)
  }
  return target
}

const SHA256_RE = /^[0-9a-f]{64}$/i

export function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

/** True when the hashes match (case-insensitive). Throws when `expected` is not a SHA-256 hex digest. */
export function sha256Matches(actual, expected) {
  if (typeof expected !== 'string' || !SHA256_RE.test(expected)) {
    throw new Error(`Invalid expected SHA-256: ${String(expected)}`)
  }
  return typeof actual === 'string' && actual.toLowerCase() === expected.toLowerCase()
}

export function assertSha256(actual, expected, label) {
  if (!sha256Matches(actual, expected)) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expected.toLowerCase()}, got ${actual}`)
  }
}

/**
 * Finds the archive entry for `from` among extracted relative paths ('/'-separated).
 * Accepts an exact match or a match under one top-level folder (BtbN zips wrap
 * everything in ffmpeg-<version>/). Throws if missing or ambiguous.
 */
export function matchArchiveEntry(entries, from) {
  const want = from.replace(/\\/g, '/').replace(/^\/+/, '')
  const norm = entries.map((e) => e.replace(/\\/g, '/'))
  const exact = norm.filter((e) => e === want)
  if (exact.length === 1) return exact[0]
  const nested = norm.filter((e) => {
    const slash = e.indexOf('/')
    return slash > 0 && e.slice(slash + 1) === want
  })
  if (nested.length === 1) return nested[0]
  if (nested.length > 1) throw new Error(`Ambiguous archive entry "${from}": ${nested.join(', ')}`)
  throw new Error(`Archive entry "${from}" not found`)
}

/** An artifact can be skipped when every output file exists with its locked hash. */
export function artifactUpToDate(artifact, currentHashes) {
  return artifact.files.every((f) => f.sha256 != null && currentHashes[f.to] != null && sha256Matches(currentHashes[f.to], f.sha256))
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

export async function sha256File(path) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

async function hashIfExists(path) {
  try {
    await stat(path)
  } catch {
    return null
  }
  return sha256File(path)
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status} ${res.statusText}): ${url}`)
  const hash = createHash('sha256')
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk)
      cb(null, chunk)
    }
  })
  await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(dest))
  return hash.digest('hex')
}

function hasCommand(cmd) {
  const probe = process.platform === 'win32' ? spawnSync('where', [cmd]) : spawnSync('/bin/sh', ['-c', `command -v ${cmd}`])
  return probe.status === 0
}

function extractZip(archive, destDir) {
  const [cmd, args] = hasCommand('unzip') ? ['unzip', ['-q', '-o', archive, '-d', destDir]] : ['tar', ['-xf', archive, '-C', destDir]]
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  if (r.status !== 0) throw new Error(`${cmd} failed for ${archive}: ${r.stderr?.toString() ?? r.error}`)
}

async function listFiles(root, dir = root) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(root, full)))
    else out.push(relative(root, full).split(sep).join('/'))
  }
  return out
}

async function finalizeFile(src, target, platformKey) {
  const tmp = `${target}.tmp`
  await copyFile(src, tmp)
  if (platformKey.startsWith('darwin')) await chmod(tmp, 0o755)
  await rename(tmp, target)
  if (process.platform === 'darwin' && platformKey.startsWith('darwin')) {
    spawnSync('xattr', ['-d', 'com.apple.quarantine', target], { stdio: 'ignore' }) // absent attr -> non-zero, ignored
  }
}

async function fetchArtifact(artifact, platformKey, binRoot, { updateLock }) {
  const targets = Object.fromEntries(artifact.files.map((f) => [f.to, resolveTargetPath(binRoot, platformKey, f.to)]))
  const current = {}
  for (const f of artifact.files) current[f.to] = await hashIfExists(targets[f.to])
  if (artifactUpToDate(artifact, current)) {
    console.log(`  ${artifact.tool}: up to date`)
    return false
  }
  if (!updateLock && artifact.files.some((f) => f.sha256 == null)) {
    throw new Error(`${platformKey}/${artifact.tool}: lock file has null file sha256; run with --update-lock`)
  }

  const work = await mkdtemp(join(tmpdir(), 'media-shelf-bin-'))
  let lockChanged = false
  try {
    console.log(`  ${artifact.tool}: downloading ${artifact.url}`)
    const archivePath = join(work, 'download')
    const archiveHash = await download(artifact.url, archivePath)
    assertSha256(archiveHash, artifact.sha256, artifact.url)

    let resolveSource
    if (artifact.archive === 'zip') {
      const out = join(work, 'x')
      await mkdir(out)
      extractZip(archivePath, out)
      const entries = await listFiles(out)
      resolveSource = (f) => join(out, ...matchArchiveEntry(entries, f.from).split('/'))
    } else if (artifact.archive == null) {
      if (artifact.files.length !== 1) throw new Error(`${artifact.tool}: non-archive artifact must have exactly one file`)
      resolveSource = () => archivePath
    } else {
      throw new Error(`${artifact.tool}: unsupported archive type ${artifact.archive}`)
    }

    await mkdir(join(binRoot, platformKey), { recursive: true })
    for (const f of artifact.files) {
      const src = resolveSource(f)
      const hash = await sha256File(src)
      if (f.sha256 == null) {
        f.sha256 = hash
        lockChanged = true
        console.log(`    ${f.to}: recorded sha256 ${hash}`)
      } else {
        assertSha256(hash, f.sha256, `${platformKey}/${f.to}`)
      }
      await finalizeFile(src, targets[f.to], platformKey)
      console.log(`    ${f.to}: ok`)
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return lockChanged
}

export async function main(argv = process.argv.slice(2), { lockPath = DEFAULT_LOCK_PATH, binRoot = DEFAULT_BIN_ROOT } = {}) {
  const opts = parseArgs(argv)
  const platforms = selectPlatforms(opts.platform)
  const lock = JSON.parse(await readFile(lockPath, 'utf8'))
  let lockChanged = false
  for (const platformKey of platforms) {
    const artifacts = lock.platforms?.[platformKey]
    if (!Array.isArray(artifacts)) throw new Error(`No entries for ${platformKey} in ${lockPath}`)
    console.log(`${platformKey}:`)
    for (const artifact of artifacts) {
      if (await fetchArtifact(artifact, platformKey, binRoot, opts)) lockChanged = true
    }
  }
  if (lockChanged) {
    await writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n')
    console.log(`Updated ${lockPath}`)
  }
}

const invokedDirectly = process.argv[1] && existsSync(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`fetch-binaries: ${err.message}`)
    process.exit(1)
  })
}
