import type { ConversionPreset } from '@shared/types'

// ffmpeg presets and ffprobe parsing (task 9.1, design D7).
// macOS encodes H.264 with VideoToolbox, Windows with libx264 veryfast. MP4 smaller never upscales.

export interface MediaInfo {
  hasVideo: boolean
  hasAudio: boolean
  height: number | null
  width: number | null
  durationSec: number | null
  videoCodec: string | null
  audioCodec: string | null
  formatName: string | null
  audioBitrate: number | null
}

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  height?: number
  width?: number
  duration?: string
  bit_rate?: string
  disposition?: { attached_pic?: number }
}

export function parseFfprobe(json: string): MediaInfo | null {
  let data: { streams?: FfprobeStream[]; format?: { duration?: string; format_name?: string } }
  try {
    data = JSON.parse(json)
  } catch {
    return null
  }
  const streams = data.streams ?? []
  // Cover art in MP3/M4A shows up as a video stream with attached_pic; it is not real video.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const dur = Number(data.format?.duration ?? video?.duration ?? audio?.duration)
  return {
    hasVideo: !!video,
    hasAudio: !!audio,
    height: video?.height ?? null,
    width: video?.width ?? null,
    durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    formatName: data.format?.format_name ?? null,
    audioBitrate: audio?.bit_rate ? Number(audio.bit_rate) : null
  }
}

export function ffprobeArgs(path: string): string[] {
  // `-i` keeps a path that starts with "-" from being read as an option.
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-i', path]
}

/** Presets that can be applied to a file (file-conversion spec: Extract audio / MP4 need video). */
export function availablePresets(info: Pick<MediaInfo, 'hasVideo' | 'hasAudio'>): ConversionPreset[] {
  const out: ConversionPreset[] = []
  if (info.hasAudio) out.push('mp3_320')
  if (info.hasVideo) out.push('mp4_compatible', 'mp4_smaller')
  if (info.hasVideo && info.hasAudio) out.push('extract_audio')
  return out
}

export function presetExtension(preset: ConversionPreset): 'mp3' | 'mp4' {
  return preset === 'mp3_320' || preset === 'extract_audio' ? 'mp3' : 'mp4'
}

export const SMALLER_MAX_HEIGHT = 720

/** yuv420p H.264 needs even width and height; this rounds odd sizes down by one pixel (e.g. 321x241 -> 320x240). */
export const EVEN_SIZE_FILTER = 'scale=trunc(iw/2)*2:trunc(ih/2)*2'

/** Video filter for an H.264 encode: the 720p cap for MP4 smaller (-2 keeps the width even), else even sizes. */
export function h264ScaleFilter(height: number | null, capHeight: number | null): string {
  if (capHeight !== null && height !== null && height > capHeight) return `scale=-2:${capHeight}`
  return EVEN_SIZE_FILTER
}

export interface ConversionArgsInput {
  preset: ConversionPreset
  input: string
  output: string
  info: Pick<MediaInfo, 'hasVideo' | 'hasAudio' | 'height'>
  platform: NodeJS.Platform
  /** MP3 bitrate in kbps; presets use 320, the Internet Archive fallback may use the user's MP3 setting. */
  mp3Kbps?: number
}

function h264(platform: NodeJS.Platform, smaller: boolean): string[] {
  if (platform === 'darwin') {
    // Constant-quality VideoToolbox encode; allow_sw falls back to software if the hardware encoder is busy.
    return ['-c:v', 'h264_videotoolbox', '-q:v', smaller ? '50' : '62', '-allow_sw', '1', '-pix_fmt', 'yuv420p', '-tag:v', 'avc1']
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', smaller ? '26' : '21', '-pix_fmt', 'yuv420p']
}

/** Fixed ffmpeg arguments per preset. Inputs are never modified: the output is always a new path. */
export function buildConversionArgs(i: ConversionArgsInput): string[] {
  const head = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error', '-i', i.input]
  const mp3 = (kbps: number) => ['-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, '-map_metadata', '0', '-f', 'mp3', i.output]
  switch (i.preset) {
    case 'mp3_320':
    case 'extract_audio':
      return [...head, ...mp3(i.mp3Kbps ?? 320)]
    case 'mp4_compatible':
    case 'mp4_smaller': {
      const smaller = i.preset === 'mp4_smaller'
      const scale = ['-vf', h264ScaleFilter(i.info.height, smaller ? SMALLER_MAX_HEIGHT : null)]
      const audio = i.info.hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', smaller ? '128k' : '192k'] : ['-an']
      return [...head, '-map', '0:v:0', ...scale, ...h264(i.platform, smaller), ...audio, '-sn', '-dn', '-movflags', '+faststart', '-f', 'mp4', i.output]
    }
  }
}

/** Re-encodes only what isn't already H.264/AAC (used after yt-dlp merges or for Internet Archive MP4s). */
export function buildH264AacFixArgs(input: string, output: string, info: MediaInfo, platform: NodeJS.Platform): string[] | null {
  const videoOk = !info.hasVideo || info.videoCodec === 'h264'
  const audioOk = !info.hasAudio || info.audioCodec === 'aac'
  if (videoOk && audioOk && info.formatName?.includes('mp4')) return null
  return [
    '-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error', '-i', input,
    ...(info.hasVideo ? ['-map', '0:v:0', ...(videoOk ? ['-c:v', 'copy'] : ['-vf', EVEN_SIZE_FILTER, ...h264(platform, false)])] : []),
    ...(info.hasAudio ? ['-map', '0:a:0', ...(audioOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'])] : []),
    '-movflags', '+faststart', '-f', 'mp4', output
  ]
}

/** Parses `-progress pipe:1` key=value lines into a percentage given the input duration. */
export function progressPercent(line: string, durationSec: number | null): number | null {
  const m = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim())
  if (!m || !durationSec) return null
  const sec = Number(m[1]) / 1_000_000
  return Math.max(0, Math.min(100, (sec / durationSec) * 100))
}
