import { readdir, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { MediaFormat } from '@shared/types'
import { downloadWithResume, fetchArchiveMetadata, fileNeedsConversion, itemTitle, rankArchiveFiles, archiveFileUrl } from '../archive/archive'
import { AppFailure } from '../errors'
import { buildConversionArgs, buildH264AacFixArgs, ffprobeArgs, parseFfprobe, presetExtension, progressPercent, availablePresets, type MediaInfo } from '../ffmpeg/ffmpeg'
import { dirExists, extOf, isWritableDir, moveToUniqueName, removeWorkFiles, workFile, workPrefix } from '../files/naming'
import { archiveThumbnailUrl, youtubeThumbnailUrl } from '../library/thumbnails'
import { OfflineError, type FetchFn } from '../net/errors'
import { capture, run } from '../tools/proc'
import type { ToolPaths } from '../tools/paths'
import { StreamProgressMerger } from '../ytdlp/progress-merger'
import { buildDownloadArgs, mapYtDlpError, parseLine } from '../ytdlp/ytdlp'
import type { JobRecord, JobResult } from './protocol'
import type { ExecContext, Executor } from './queue'

// Job executors (tasks 8.3, 8.5, 9.1, design D7). They run in the job runner utility process, spawn
// yt-dlp / ffmpeg asynchronously, write only `ms-<job>.` work files, and atomically rename on success.

export interface ExecutorEnv {
  tools: ToolPaths
  platform: NodeJS.Platform
  cacheDir: string
  fetchFn: FetchFn
  /** Updates yt-dlp (waiting for other yt-dlp runs to end). Resolves true if a newer version was installed. */
  requestUpdate(): Promise<boolean>
  ytDlpActive(delta: 1 | -1): void
}

export async function probe(ffprobe: string, path: string): Promise<MediaInfo | null> {
  const out = await capture(ffprobe, ffprobeArgs(path), 30_000)
  return out ? parseFfprobe(out) : null
}

async function ensureFolder(dir: string, notWritable: 'folder_unavailable' | 'folder_not_writable'): Promise<void> {
  if (await isWritableDir(dir)) return
  if (notWritable === 'folder_not_writable' || (await dirExists(dir))) {
    throw AppFailure.of(notWritable === 'folder_not_writable' ? 'folder_not_writable' : 'folder_unavailable')
  }
  throw AppFailure.of('folder_unavailable')
}

/** Runs ffmpeg with -progress output and maps it to percent. */
async function ffmpeg(env: ExecutorEnv, args: string[], durationSec: number | null, ctx: ExecContext): Promise<void> {
  const r = await run(env.tools.ffmpeg, args, {
    signal: ctx.signal,
    onStdoutLine: (line) => {
      const p = progressPercent(line, durationSec)
      if (p !== null) ctx.progress({ percent: p, speedBps: null, etaSec: null })
    }
  })
  if (r.aborted) throw new Error('aborted')
  if (r.code !== 0) {
    if (/No space left|Permission denied|Read-only file system/i.test(r.stderr)) throw AppFailure.of('folder_unavailable')
    throw AppFailure.of('unknown', 'The conversion failed. The file may be damaged or in an unsupported format.')
  }
}

/** Ensures an MP4 has H.264 video and AAC audio, re-encoding only what's needed. Returns the (possibly new) path. */
async function ensureH264Aac(env: ExecutorEnv, job: JobRecord, path: string, ctx: ExecContext): Promise<string> {
  const info = await probe(env.tools.ffprobe, path)
  if (!info) throw AppFailure.of('unknown', 'The downloaded file could not be read.')
  const fixed = join(job.options.destFolder, `${workPrefix(job.id)}fix.mp4.part`)
  const args = buildH264AacFixArgs(path, fixed, info, env.platform)
  if (!args) return path
  await ffmpeg(env, args, info.durationSec, ctx)
  await rm(path, { force: true })
  return fixed
}

async function finish(job: JobRecord, work: string, title: string, ext: string, extra: Omit<JobResult, 'outputPath' | 'title' | 'sizeBytes' | 'format'>): Promise<JobResult> {
  const out = await moveToUniqueName(work, job.options.destFolder, title, ext)
  const size = (await stat(out)).size
  return { outputPath: out, title, sizeBytes: size, format: ext, ...extra }
}

async function findWorkOutput(dir: string, jobId: string, ext: string): Promise<string | null> {
  const prefix = workPrefix(jobId)
  try {
    const names = await readdir(dir)
    const hit = names.find((n) => n.startsWith(prefix) && n.endsWith(`.${ext}`))
    return hit ? join(dir, hit) : null
  } catch {
    return null
  }
}

async function youtube(env: ExecutorEnv, job: JobRecord, ctx: ExecContext): Promise<JobResult> {
  if (job.input.type !== 'youtube') throw new Error('bad input')
  const input = job.input
  const dest = job.options.destFolder
  await ensureFolder(dest, 'folder_unavailable')
  const format = job.format as MediaFormat

  let updatedOnce = false
  for (;;) {
    let title = job.title
    let filePath: string | null = null
    const merger = new StreamProgressMerger(format === 'mp4' ? 2 : 1)
    const args = buildDownloadArgs({
      url: input.url,
      format,
      mp3Bitrate: job.options.mp3Bitrate,
      mp4MaxHeight: job.options.mp4MaxHeight,
      destDir: dest,
      jobId: job.id,
      ffmpegPath: env.tools.ffmpeg,
      denoPath: env.tools.deno,
      cacheDir: env.cacheDir
    })
    env.ytDlpActive(1)
    let r
    try {
      r = await run(env.tools.ytDlp, args, {
        signal: ctx.signal,
        onStdoutLine: (line) => {
          const parsed = parseLine(line)
          if (!parsed) return
          if (parsed.type === 'progress') {
            const p = parsed.progress
            ctx.progress({ percent: merger.update(p.downloadedBytes, p.percent), speedBps: p.speedBps, etaSec: p.etaSec })
          } else if (parsed.type === 'info') {
            if (parsed.title) {
              title = parsed.title
              ctx.title(title)
            }
          } else if (parsed.type === 'file') {
            filePath = parsed.path
          }
        }
      })
    } finally {
      env.ytDlpActive(-1)
    }
    if (r.aborted) throw new Error('aborted')
    if (r.code !== 0) {
      const mapped = mapYtDlpError(r.stderr)
      if (mapped.code === 'offline') throw new OfflineError(new Error(r.stderr.slice(-500)))
      if (mapped.outdated && !updatedOnce) {
        updatedOnce = true
        if (await env.requestUpdate()) continue // retry once with the new yt-dlp (D6)
      }
      throw AppFailure.of(mapped.code)
    }
    let work = filePath ?? (await findWorkOutput(dest, job.id, format))
    if (!work) throw AppFailure.of('unknown', 'The download finished but no file was produced.')
    if (format === 'mp4') work = await ensureH264Aac(env, job, work, ctx)
    // yt-dlp's thumbnail URLs carry signed query params; the plain i.ytimg.com URL is stable and cacheable.
    return finish(job, work, title, format, {
      mediaKind: format === 'mp3' ? 'audio' : 'video',
      sourceId: input.videoId,
      thumbnailUrl: youtubeThumbnailUrl(input.videoId)
    })
  }
}

async function archive(env: ExecutorEnv, job: JobRecord, ctx: ExecContext): Promise<JobResult> {
  if (job.input.type !== 'archive') throw new Error('bad input')
  const { archiveId } = job.input
  const dest = job.options.destFolder
  await ensureFolder(dest, 'folder_unavailable')
  const format = job.format as MediaFormat

  const meta = await fetchArchiveMetadata(env.fetchFn, archiveId)
  const ranked = rankArchiveFiles(archiveId, meta, format)
  const fileName = job.input.file ?? ranked.files.find((f) => f.preselected)?.name
  if (!fileName) throw AppFailure.of('not_found', 'This Internet Archive item has no audio or video files.')
  const iaFile = meta.files?.find((f) => f.name === fileName)
  if (!iaFile) throw AppFailure.of('not_found', 'This file is no longer part of the Internet Archive item.')

  const groups = new Set(ranked.files.filter((f) => f.preselected).map((f) => f.name))
  const stem = basename(fileName, extname(fileName))
  const title = iaFile.title ?? (groups.size > 1 || job.input.file ? `${itemTitle(meta, archiveId)} - ${stem}` : itemTitle(meta, archiveId))
  ctx.title(title)

  const ext = extOf(fileName) || 'bin'
  const downloadPath = workFile(dest, job.id, `dl.${ext}`)
  await downloadWithResume(env.fetchFn, archiveFileUrl(archiveId, fileName), downloadPath, {
    signal: ctx.signal,
    onProgress: (p) => ctx.progress({ percent: p.percent, speedBps: p.speedBps, etaSec: p.etaSec })
  })

  let work = downloadPath
  if (fileNeedsConversion(fileName, iaFile.format, format)) {
    // Fallback conversion through the user-conversion presets; the intermediate file is deleted (D7).
    const info = await probe(env.tools.ffprobe, downloadPath)
    if (!info || (!info.hasAudio && !info.hasVideo)) throw AppFailure.of('unsupported_file', 'The Internet Archive file has no readable audio or video.')
    const preset = format === 'mp3' ? (info.hasVideo ? 'extract_audio' : 'mp3_320') : 'mp4_compatible'
    if (!availablePresets(info).includes(preset)) throw AppFailure.of('unsupported_file', 'This file can’t be converted to the chosen format.')
    const converted = workFile(dest, job.id, `conv.${format}`)
    ctx.progress({ percent: 0, speedBps: null, etaSec: null })
    await ffmpeg(env, buildConversionArgs({ preset, input: downloadPath, output: converted, info, platform: env.platform, mp3Kbps: job.options.mp3Bitrate }), info.durationSec, ctx)
    await rm(downloadPath, { force: true })
    work = converted
  } else if (format === 'mp4') {
    work = await ensureH264Aac(env, job, work, ctx)
  }
  return finish(job, work, title, format, {
    mediaKind: format === 'mp3' ? 'audio' : 'video',
    sourceId: archiveId,
    thumbnailUrl: archiveThumbnailUrl(archiveId)
  })
}

async function conversion(env: ExecutorEnv, job: JobRecord, ctx: ExecContext): Promise<JobResult> {
  if (job.input.type !== 'conversion') throw new Error('bad input')
  const { inputPath, preset, output } = job.input
  const dest = job.options.destFolder
  if (output === 'next_to_original') {
    if (!(await isWritableDir(dest))) {
      throw AppFailure.of('folder_not_writable', 'The original file’s folder can’t be written to. Choose “Download folder” as the output and try again.')
    }
  } else {
    await ensureFolder(dest, 'folder_unavailable')
  }
  const info = await probe(env.tools.ffprobe, inputPath)
  if (!info) {
    try {
      await stat(inputPath)
    } catch {
      throw AppFailure.of('file_missing', `“${basename(inputPath)}” is no longer at its location.`)
    }
    throw AppFailure.of('unsupported_file', `“${basename(inputPath)}” has no readable audio or video.`)
  }
  if (!availablePresets(info).includes(preset)) {
    throw AppFailure.of('unsupported_file', `This preset isn’t available for “${basename(inputPath)}”.`)
  }
  const ext = presetExtension(preset)
  const work = workFile(dest, job.id, ext)
  await ffmpeg(env, buildConversionArgs({ preset, input: inputPath, output: work, info, platform: env.platform }), info.durationSec, ctx)
  const title = basename(inputPath, extname(inputPath))
  return finish(job, work, title, ext, { mediaKind: ext === 'mp3' ? 'audio' : 'video', sourceId: null, thumbnailUrl: null })
}

export function createExecutor(env: ExecutorEnv): Executor {
  return (job, ctx) => {
    switch (job.input.type) {
      case 'youtube':
        return youtube(env, job, ctx)
      case 'archive':
        return archive(env, job, ctx)
      case 'conversion':
        return conversion(env, job, ctx)
      case 'deferred':
        // Main expands deferred jobs itself and never hands them to the runner.
        return Promise.reject(new Error('deferred jobs are expanded by main'))
    }
  }
}

/** Removes a job's partial files (cancel and failure, design D7). Originals are never touched. */
export async function cleanupJob(job: JobRecord): Promise<void> {
  await removeWorkFiles(job.options.destFolder, job.id)
}
