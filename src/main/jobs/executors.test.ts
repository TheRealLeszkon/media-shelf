import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobState } from '@shared/types'
import { cleanupJob, createExecutor, type ExecutorEnv } from './executors'
import { JobQueue } from './queue'
import { makeJob } from './test-helpers'

// Drives the real executors with a fake yt-dlp script (no network): progress parsing, title, atomic rename,
// update-and-retry-once on extraction failures (task 8.4), error mapping (8.6) and cancel cleanup (7.2).

const FAKE_YTDLP = `#!/bin/sh
DIR="$(cd "$(dirname "$0")" && pwd)"
MODE=$(cat "$DIR/mode")
echo run >> "$DIR/runs"
OUT=""; prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then OUT="$a"; fi
  prev="$a"
done
FILE=$(echo "$OUT" | sed 's/%(ext)s/mp3/')
case "$MODE" in
  outdated-once) if [ ! -f "$DIR/updated" ]; then cat "$DIR/nsig.txt" >&2; exit 1; fi ;;
  outdated-always) cat "$DIR/nsig.txt" >&2; exit 1 ;;
  private) cat "$DIR/private.txt" >&2; exit 1 ;;
  offline) cat "$DIR/dns.txt" >&2; exit 1 ;;
esac
echo '[ms-info] {"id": "aaaaaaaaaaa", "title": "Fake: Title?", "thumbnail": null}'
echo "[ms-progress] 50 100 NA 1000 1"
if [ "$MODE" = slow ]; then echo partial > "$FILE.part"; sleep 30; fi
echo "[ms-progress] 100 100 NA 1000 0"
echo data > "$FILE"
echo "[ms-file] $FILE"
`

const fixtures = join(import.meta.dirname, '..', 'ytdlp', '__fixtures__')

describe.skipIf(process.platform === 'win32')('executors with a fake yt-dlp', () => {
  let dir: string
  let bin: string
  let dest: string
  let updates: ReturnType<typeof vi.fn>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ms-exec-'))
    bin = join(dir, 'bin')
    dest = join(dir, 'Downloads')
    mkdirSync(bin)
    mkdirSync(dest)
    writeFileSync(join(bin, 'yt-dlp'), FAKE_YTDLP)
    chmodSync(join(bin, 'yt-dlp'), 0o755)
    copyFileSync(join(fixtures, 'nsig-outdated.stderr.txt'), join(bin, 'nsig.txt'))
    copyFileSync(join(fixtures, 'private.stderr.txt'), join(bin, 'private.txt'))
    copyFileSync(join(fixtures, 'dns-failure.stderr.txt'), join(bin, 'dns.txt'))
    updates = vi.fn(async () => {
      writeFileSync(join(bin, 'updated'), '')
      return true
    })
  })
  afterEach(() => {
    chmodSync(dest, 0o755)
    rmSync(dir, { recursive: true, force: true })
  })

  function env(over: Partial<ExecutorEnv> = {}): ExecutorEnv {
    return {
      tools: { ffmpeg: join(bin, 'ffmpeg'), ffprobe: join(bin, 'ffprobe'), deno: join(bin, 'deno'), ytDlp: join(bin, 'yt-dlp'), ytDlpBundled: join(bin, 'yt-dlp') },
      platform: process.platform,
      cacheDir: join(dir, 'cache'),
      fetchFn: async () => {
        throw new Error('no network in unit tests')
      },
      requestUpdate: updates as unknown as () => Promise<boolean>,
      ytDlpActive: () => undefined,
      ...over
    }
  }

  function runJob(mode: string, jobOver: Parameters<typeof makeJob>[0] = { id: 'j1' }, e = env()) {
    writeFileSync(join(bin, 'mode'), mode)
    const states: JobState[] = []
    const progress: Array<number | null> = []
    let result: unknown
    let error: unknown
    const job = makeJob({ ...jobOver, options: { destFolder: dest, mp3Bitrate: 320, mp4MaxHeight: 1080, ...jobOver.options } })
    const done = new Promise<void>((resolve) => {
      const q = new JobQueue(
        createExecutor(e),
        {
          state: (_id, s, extra) => {
            states.push(s)
            if (extra?.result) result = extra.result
            if (extra?.error) error = extra.error
            if (s === 'completed' || s === 'failed' || s === 'cancelled') resolve()
          },
          progress: (_id, p) => progress.push(p.percent),
          title: () => undefined,
          networkFailure: () => {
            states.push('paused')
            resolve()
          }
        },
        cleanupJob
      )
      q.add(job)
      ;(runJob as unknown as { queue: JobQueue }).queue = q
    })
    return { done, states, progress, job, get result() { return result }, get error() { return error } }
  }

  const runs = () => (existsSync(join(bin, 'runs')) ? readFileSync(join(bin, 'runs'), 'utf8').trim().split('\n').length : 0)

  it('downloads, reports progress and renames to the sanitized title', async () => {
    const r = runJob('ok')
    await r.done
    expect(r.states).toEqual(['waiting', 'running', 'completed'])
    expect(r.progress).toEqual([50, 100])
    expect(r.result).toMatchObject({ title: 'Fake: Title?', format: 'mp3', mediaKind: 'audio', sourceId: 'j1', outputPath: join(dest, 'Fake_ Title_.mp3') })
    expect(readdirSync(dest)).toEqual(['Fake_ Title_.mp3'])
  })

  it('never overwrites: a second download gets a numbered name', async () => {
    writeFileSync(join(dest, 'Fake_ Title_.mp3'), 'original')
    const r = runJob('ok')
    await r.done
    expect(readdirSync(dest).sort()).toEqual(['Fake_ Title_ (2).mp3', 'Fake_ Title_.mp3'])
  })

  it('updates yt-dlp and retries once after an extraction failure (spec: Extraction fails after a YouTube change)', async () => {
    const r = runJob('outdated-once')
    await r.done
    expect(updates).toHaveBeenCalledTimes(1)
    expect(runs()).toBe(2)
    expect(r.states.at(-1)).toBe('completed')
  })

  it('reports failure after one update-and-retry if extraction still fails', async () => {
    const r = runJob('outdated-always')
    await r.done
    expect(updates).toHaveBeenCalledTimes(1)
    expect(runs()).toBe(2)
    expect(r.error).toMatchObject({ code: 'downloader_outdated' })
  })

  it('does not retry when no newer yt-dlp exists', async () => {
    const noUpdate = vi.fn(async () => false)
    const r = runJob('outdated-always', { id: 'j1' }, env({ requestUpdate: noUpdate }))
    await r.done
    expect(noUpdate).toHaveBeenCalledTimes(1)
    expect(runs()).toBe(1)
    expect(r.states.at(-1)).toBe('failed')
  })

  it('maps a private video to the plain message (spec: Private video)', async () => {
    const r = runJob('private')
    await r.done
    expect(r.error).toEqual({ code: 'video_unavailable', message: 'This video isn’t available for download.' })
    expect(updates).not.toHaveBeenCalled()
  })

  it('treats a connection failure as a pause, not a failure', async () => {
    const r = runJob('offline')
    await r.done
    expect(r.states).toContain('paused')
    expect(r.states).not.toContain('failed')
  })

  it('fails with "folder unavailable" when the download drive is gone (spec: Unplugged download drive)', async () => {
    const r = runJob('ok', { id: 'j1', options: { destFolder: join(dir, 'Volumes', 'Unplugged'), mp3Bitrate: 320, mp4MaxHeight: 1080 } })
    await r.done
    expect(r.error).toMatchObject({ code: 'folder_unavailable' })
    expect((r.error as { message: string }).message).not.toMatch(/offline/i)
  })

  it('cancelling a running download kills yt-dlp and removes partial files (spec: Cancel a running download)', async () => {
    writeFileSync(join(dest, 'keep.mp3'), 'user file')
    const r = runJob('slow')
    await vi.waitFor(() => expect(readdirSync(dest).some((n) => n.endsWith('.part'))).toBe(true), { timeout: 5000 })
    ;(runJob as unknown as { queue: JobQueue }).queue.cancel(r.job.id)
    await r.done
    expect(r.states.at(-1)).toBe('cancelled')
    expect(readdirSync(dest)).toEqual(['keep.mp3'])
  }, 15_000)

  it('rejects next-to-original conversions into an unwritable folder with a download-folder suggestion (spec: Original folder not writable)', async () => {
    if (process.getuid?.() === 0) return
    writeFileSync(join(dest, 'trip.mov'), 'x')
    chmodSync(dest, 0o555)
    const r = runJob('ok', {
      id: 'c1',
      kind: 'conversion',
      input: { type: 'conversion', inputPath: join(dest, 'trip.mov'), preset: 'mp4_compatible', output: 'next_to_original' },
      options: { destFolder: dest, mp3Bitrate: 320, mp4MaxHeight: 1080 }
    })
    await r.done
    expect(r.error).toMatchObject({ code: 'folder_not_writable' })
    expect((r.error as { message: string }).message).toMatch(/Download folder/i)
  })
})
