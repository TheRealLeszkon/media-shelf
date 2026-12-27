import { describe, expect, it } from 'vitest'
import { availablePresets, buildConversionArgs, buildH264AacFixArgs, parseFfprobe, presetExtension, progressPercent, type MediaInfo } from './ffmpeg'

const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]
const video = (height: number) => ({ hasVideo: true, hasAudio: true, height })

describe('buildConversionArgs', () => {
  it('MP3 320 encodes audio only with libmp3lame at 320 kbps', () => {
    const a = buildConversionArgs({ preset: 'mp3_320', input: '/in/song.flac', output: '/out/x.mp3.part', info: { hasVideo: false, hasAudio: true, height: null }, platform: 'darwin' })
    expect(after(a, '-c:a')).toBe('libmp3lame')
    expect(after(a, '-b:a')).toBe('320k')
    expect(a).toContain('-vn')
    expect(after(a, '-f')).toBe('mp3')
    expect(after(a, '-i')).toBe('/in/song.flac')
    expect(a.at(-1)).toBe('/out/x.mp3.part')
  })

  it('uses VideoToolbox on macOS and libx264 veryfast on Windows', () => {
    const mac = buildConversionArgs({ preset: 'mp4_compatible', input: 'i', output: 'o', info: video(1080), platform: 'darwin' })
    expect(after(mac, '-c:v')).toBe('h264_videotoolbox')
    const win = buildConversionArgs({ preset: 'mp4_compatible', input: 'i', output: 'o', info: video(1080), platform: 'win32' })
    expect(after(win, '-c:v')).toBe('libx264')
    expect(after(win, '-preset')).toBe('veryfast')
    for (const a of [mac, win]) {
      expect(after(a, '-c:a')).toBe('aac')
      expect(after(a, '-f')).toBe('mp4')
      expect(after(a, '-vf')).toBe('scale=trunc(iw/2)*2:trunc(ih/2)*2') // compatible keeps the size (rounded to even)
    }
  })

  it('MP4 smaller scales 4K down to 720p', () => {
    const a = buildConversionArgs({ preset: 'mp4_smaller', input: 'i', output: 'o', info: video(2160), platform: 'win32' })
    expect(after(a, '-vf')).toBe('scale=-2:720')
  })

  it('MP4 smaller never upscales (480p stays 480p, 720p stays 720p)', () => {
    for (const h of [480, 720]) {
      expect(after(buildConversionArgs({ preset: 'mp4_smaller', input: 'i', output: 'o', info: video(h), platform: 'darwin' }), '-vf')).toBe('scale=trunc(iw/2)*2:trunc(ih/2)*2')
    }
  })

  it('forces even dimensions for every H.264 encode (odd sizes fail with yuv420p)', () => {
    for (const preset of ['mp4_compatible', 'mp4_smaller'] as const) {
      const a = buildConversionArgs({ preset, input: 'i', output: 'o', info: video(241), platform: 'win32' })
      expect(after(a, '-vf')).toBe('scale=trunc(iw/2)*2:trunc(ih/2)*2')
      expect(a.indexOf('-vf')).toBeLessThan(a.indexOf('-c:v'))
    }
    const fix = buildH264AacFixArgs('in.webm', 'out.mp4', { hasVideo: true, hasAudio: true, height: 241, videoCodec: 'vp9', audioCodec: 'aac', formatName: 'matroska,webm', durationSec: 1 } as MediaInfo, 'darwin')!
    expect(after(fix, '-vf')).toBe('scale=trunc(iw/2)*2:trunc(ih/2)*2')
  })

  it('drops audio for silent videos', () => {
    const a = buildConversionArgs({ preset: 'mp4_compatible', input: 'i', output: 'o', info: { hasVideo: true, hasAudio: false, height: 720 }, platform: 'darwin' })
    expect(a).toContain('-an')
    expect(a).not.toContain('0:a:0')
  })

  it('extract audio writes MP3 320 from the audio track', () => {
    const a = buildConversionArgs({ preset: 'extract_audio', input: 'i', output: 'o', info: video(1080), platform: 'darwin' })
    expect(after(a, '-map')).toBe('0:a:0')
    expect(after(a, '-b:a')).toBe('320k')
  })
})

describe('availablePresets', () => {
  it('marks video presets unavailable for audio-only files', () => {
    expect(availablePresets({ hasVideo: false, hasAudio: true })).toEqual(['mp3_320'])
    expect(availablePresets({ hasVideo: true, hasAudio: true })).toEqual(['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio'])
    expect(availablePresets({ hasVideo: true, hasAudio: false })).toEqual(['mp4_compatible', 'mp4_smaller'])
    expect(availablePresets({ hasVideo: false, hasAudio: false })).toEqual([])
    expect(presetExtension('extract_audio')).toBe('mp3')
    expect(presetExtension('mp4_smaller')).toBe('mp4')
  })
})

describe('parseFfprobe', () => {
  it('reads streams, ignoring cover art', () => {
    const info = parseFfprobe(
      JSON.stringify({
        streams: [
          { codec_type: 'audio', codec_name: 'mp3', bit_rate: '320000' },
          { codec_type: 'video', codec_name: 'mjpeg', height: 500, disposition: { attached_pic: 1 } }
        ],
        format: { duration: '215.4', format_name: 'mp3' }
      })
    )
    expect(info).toMatchObject({ hasVideo: false, hasAudio: true, height: null, durationSec: 215.4, audioCodec: 'mp3', audioBitrate: 320000 })
    const v = parseFfprobe(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', height: 2160, width: 3840 }], format: { duration: '10', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' } }))
    expect(v).toMatchObject({ hasVideo: true, hasAudio: false, height: 2160, videoCodec: 'h264' })
    expect(parseFfprobe('not json')).toBeNull()
    expect(parseFfprobe('{}')).toMatchObject({ hasVideo: false, hasAudio: false })
  })
})

describe('buildH264AacFixArgs', () => {
  const base: MediaInfo = { hasVideo: true, hasAudio: true, height: 1080, width: 1920, durationSec: 10, videoCodec: 'h264', audioCodec: 'aac', formatName: 'mov,mp4,m4a', audioBitrate: null }
  it('skips files that are already H.264/AAC MP4', () => {
    expect(buildH264AacFixArgs('i', 'o', base, 'darwin')).toBeNull()
  })
  it('re-encodes only the stream that needs it', () => {
    const a = buildH264AacFixArgs('i', 'o', { ...base, audioCodec: 'opus' }, 'win32')!
    expect(a.join(' ')).toContain('-c:v copy')
    expect(a.join(' ')).toContain('-c:a aac')
    const v = buildH264AacFixArgs('i', 'o', { ...base, videoCodec: 'vp9' }, 'win32')!
    expect(v.join(' ')).toContain('-c:v libx264')
    expect(v.join(' ')).toContain('-c:a copy')
  })
})

describe('progressPercent', () => {
  it('converts out_time to percent', () => {
    expect(progressPercent('out_time_us=5000000', 10)).toBe(50)
    expect(progressPercent('out_time_ms=20000000', 10)).toBe(100)
    expect(progressPercent('frame=10', 10)).toBeNull()
    expect(progressPercent('out_time_us=1', null)).toBeNull()
  })
})
