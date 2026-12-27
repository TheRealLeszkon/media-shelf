import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type { ProbeResult } from '@shared/types'
import { appError } from '../errors'
import { availablePresets, type MediaInfo } from './ffmpeg'

// convert:probe (task 9.1/9.2 main side): name, size, streams and available presets per file, via ffprobe.

const PARALLEL = 4

export async function probeFiles(paths: string[], probe: (path: string) => Promise<MediaInfo | null>): Promise<ProbeResult[]> {
  if (!Array.isArray(paths)) return []
  const list = paths.filter((p): p is string => typeof p === 'string').slice(0, 200)
  const results: ProbeResult[] = new Array(list.length)
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const i = next++
      results[i] = await probeOne(list[i]!, probe)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker))
  return results
}

async function probeOne(path: string, probe: (path: string) => Promise<MediaInfo | null>): Promise<ProbeResult> {
  const name = basename(path)
  const base: ProbeResult = { path, name, sizeBytes: 0, hasVideo: false, hasAudio: false, height: null, durationSec: null, availablePresets: [] }
  if (!isAbsolute(path)) return { ...base, error: appError('unsupported_file', `“${name}” can’t be opened.`) }
  try {
    const s = await stat(path)
    if (!s.isFile()) return { ...base, error: appError('unsupported_file', `“${name}” isn’t a file.`) }
    base.sizeBytes = s.size
  } catch {
    return { ...base, error: appError('file_missing', `“${name}” wasn’t found.`) }
  }
  const info = await probe(path)
  if (!info || (!info.hasAudio && !info.hasVideo)) {
    return { ...base, error: appError('unsupported_file', `“${name}” has no readable audio or video.`) }
  }
  return {
    ...base,
    hasVideo: info.hasVideo,
    hasAudio: info.hasAudio,
    height: info.height,
    durationSec: info.durationSec,
    availablePresets: availablePresets(info)
  }
}
