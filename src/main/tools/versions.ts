import { capture } from './proc'

export async function ytDlpVersion(bin: string): Promise<string | null> {
  // The one-file yt-dlp build unpacks itself on start, which can take a while on a cold disk.
  const out = await capture(bin, ['--version'], 60_000)
  const v = out?.trim().split(/\s+/)[0]
  return v ? v : null
}

export function parseFfmpegVersion(output: string | null): string | null {
  const m = /^ffmpeg version (\S+)/m.exec(output ?? '')
  if (!m) return null
  // Builds often append "-<vendor url>" or "-static"; keep the version number itself.
  const v = m[1]!
  const num = /^n?(\d+(?:\.\d+)*)/.exec(v)
  return num ? num[1]! : v
}

export async function ffmpegVersion(bin: string): Promise<string | null> {
  return parseFfmpegVersion(await capture(bin, ['-hide_banner', '-version']))
}

/** Compares yt-dlp versions like 2026.12.12 or 2026.12.12.232847. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}
