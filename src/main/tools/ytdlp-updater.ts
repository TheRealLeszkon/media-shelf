import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { FetchFn } from '../net/errors'
import { OfflineError } from '../net/errors'
import { compareVersions } from './versions'

// yt-dlp self-update (task 8.4, design D6):
// - first run copies the bundled binary into app data (writable);
// - checks the latest release at most once per 24 h while online, and on demand;
// - downloads the platform binary, verifies it against the published SHA2-256SUMS;
// - swaps the binary only when no yt-dlp process is running.

export const RELEASE_FEED = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

export function releaseAssetName(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'win32') return arch === 'arm64' ? 'yt-dlp_arm64.exe' : 'yt-dlp.exe'
  if (platform === 'darwin') return 'yt-dlp_macos'
  return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
}

export function parseSha256Sums(text: string, assetName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (m && m[2]!.trim() === assetName) return m[1]!.toLowerCase()
  }
  return null
}

export type UpdateOutcome =
  | { status: 'updated'; version: string }
  | { status: 'current'; version: string | null }
  | { status: 'offline' }
  | { status: 'failed'; reason: string }

export interface YtDlpUpdaterDeps {
  binPath: string
  bundledPath: string
  fetchFn: FetchFn
  platform: NodeJS.Platform
  arch: string
  getVersion: (bin: string) => Promise<string | null>
  /** True when no yt-dlp process is running, so the binary can be replaced. */
  isIdle: () => boolean
  feedUrl?: string
  idlePollMs?: number
  /** Give up waiting for idle after this long (the update is retried on the next check). */
  idleTimeoutMs?: number
}

interface Release {
  tag_name?: string
  assets?: Array<{ name?: string; browser_download_url?: string }>
}

export class YtDlpUpdater {
  private running: Promise<UpdateOutcome> | null = null
  private _updating = false

  constructor(private readonly deps: YtDlpUpdaterDeps) {}

  get updating(): boolean {
    return this._updating
  }

  /** Copies the bundled binary into app data if missing, or if the bundled one is newer (after an app update). */
  async ensureCopy(): Promise<void> {
    const { binPath, bundledPath } = this.deps
    // A marker of the bundled binary's size+mtime avoids starting yt-dlp (slow) on every launch:
    // versions are compared only when the app shipped a different bundled binary.
    const marker = `${binPath}.bundled`
    const bundled = await stat(bundledPath)
    const stamp = `${bundled.size}:${Math.round(bundled.mtimeMs)}`
    let needCopy = false
    try {
      await stat(binPath)
      const seen = await readFile(marker, 'utf8').catch(() => '')
      if (seen === stamp) return
      const [have, shipped] = await Promise.all([this.deps.getVersion(binPath), this.deps.getVersion(bundledPath)])
      if (!have || (shipped && compareVersions(shipped, have) > 0)) needCopy = true
    } catch {
      needCopy = true
    }
    if (needCopy) {
      await mkdir(dirname(binPath), { recursive: true })
      const tmp = `${binPath}.copy`
      await copyFile(bundledPath, tmp)
      if (this.deps.platform !== 'win32') await chmod(tmp, 0o755)
      if (!(await this.swapWhenIdle(tmp))) return
    }
    await writeFile(marker, stamp)
  }

  /** Checks the release feed and installs a newer verified binary. Concurrent calls share one run. */
  check(): Promise<UpdateOutcome> {
    this.running ??= this.doCheck().finally(() => {
      this.running = null
      this._updating = false
    })
    return this.running
  }

  private async doCheck(): Promise<UpdateOutcome> {
    const { fetchFn } = this.deps
    try {
      const current = await this.deps.getVersion(this.deps.binPath)
      const res = await fetchFn(this.deps.feedUrl ?? RELEASE_FEED, { headers: { Accept: 'application/vnd.github+json' } })
      if (!res.ok) return { status: 'failed', reason: `release feed HTTP ${res.status}` }
      const release = (await res.json()) as Release
      const latest = release.tag_name?.replace(/^v/, '')
      if (!latest) return { status: 'failed', reason: 'release feed has no tag' }
      if (current && compareVersions(latest, current) <= 0) return { status: 'current', version: current }

      this._updating = true
      const assetName = releaseAssetName(this.deps.platform, this.deps.arch)
      const asset = release.assets?.find((a) => a.name === assetName)
      const sums = release.assets?.find((a) => a.name === 'SHA2-256SUMS')
      if (!asset?.browser_download_url || !sums?.browser_download_url) return { status: 'failed', reason: 'release assets missing' }

      const sumsRes = await fetchFn(sums.browser_download_url)
      if (!sumsRes.ok) return { status: 'failed', reason: `checksums HTTP ${sumsRes.status}` }
      const expected = parseSha256Sums(await sumsRes.text(), assetName)
      if (!expected) return { status: 'failed', reason: 'no checksum for asset' }

      // The binary (~38 MB) has no overall deadline: fetchFn only times out the headers and stalled reads.
      const binRes = await fetchFn(asset.browser_download_url)
      if (!binRes.ok || !binRes.body) return { status: 'failed', reason: `download HTTP ${binRes.status}` }
      const tmp = `${this.deps.binPath}.new`
      await mkdir(dirname(tmp), { recursive: true })
      let actual: string
      try {
        actual = await streamToFile(binRes.body, tmp)
      } catch (err) {
        await rm(tmp, { force: true })
        throw err
      }
      if (actual !== expected) {
        await rm(tmp, { force: true })
        return { status: 'failed', reason: 'checksum mismatch' }
      }
      if (this.deps.platform !== 'win32') await chmod(tmp, 0o755)
      const swapped = await this.swapWhenIdle(tmp)
      if (!swapped) return { status: 'failed', reason: 'yt-dlp stayed busy' }
      const version = (await this.deps.getVersion(this.deps.binPath)) ?? latest
      return { status: 'updated', version }
    } catch (err) {
      if (err instanceof OfflineError) return { status: 'offline' }
      return { status: 'failed', reason: (err as Error).message }
    }
  }

  private async swapWhenIdle(tmp: string): Promise<boolean> {
    const poll = this.deps.idlePollMs ?? 2000
    const deadline = Date.now() + (this.deps.idleTimeoutMs ?? 6 * 60 * 60 * 1000)
    while (!this.deps.isIdle()) {
      if (Date.now() > deadline) {
        await rm(tmp, { force: true })
        return false
      }
      await new Promise((r) => setTimeout(r, poll))
    }
    await rename(tmp, this.deps.binPath)
    return true
  }
}

/**
 * Streams a body into `path` while hashing it chunk by chunk, so the main process never holds the whole binary
 * in memory or hashes it in one blocking call. Resolves the hex SHA-256 of what was written.
 */
export async function streamToFile(body: ReadableStream<Uint8Array>, path: string): Promise<string> {
  const hash = createHash('sha256')
  const out = createWriteStream(path)
  const failed = once(out, 'error').then(([err]) => Promise.reject(err as Error))
  failed.catch(() => undefined)
  try {
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), failed])
      if (done) break
      hash.update(value)
      if (!out.write(value)) await Promise.race([once(out, 'drain'), failed])
    }
    out.end()
    await Promise.race([once(out, 'close'), failed])
  } catch (err) {
    out.destroy()
    throw err
  }
  return hash.digest('hex')
}

/** True when the last check is older than 24 h (or never happened). */
export function isCheckDue(lastCheckedAt: number | null, now: number): boolean {
  return lastCheckedAt === null || now - lastCheckedAt >= CHECK_INTERVAL_MS
}
