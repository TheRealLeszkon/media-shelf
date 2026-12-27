import { join } from 'node:path'

// Bundled binaries (design D6): ffmpeg, ffprobe, yt-dlp and deno.
// Packaged: <resources>/bin/. Dev: <repo>/resources/bin/<platform>-<arch>/. Override: MEDIA_SHELF_BIN_DIR.

export interface ToolPaths {
  ffmpeg: string
  ffprobe: string
  deno: string
  /** The read-only copy shipped with the app. */
  ytDlpBundled: string
  /** The writable copy in app data that every run uses (D6). */
  ytDlp: string
}

export interface BinDirOptions {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  platform: NodeJS.Platform
  arch: string
  env: Record<string, string | undefined>
}

export function binDir(o: BinDirOptions): string {
  const override = o.env['MEDIA_SHELF_BIN_DIR']
  if (override) return override
  if (o.isPackaged) return join(o.resourcesPath, 'bin')
  return join(o.appPath, 'resources', 'bin', `${o.platform}-${o.arch}`)
}

export function exe(name: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? `${name}.exe` : name
}

export function toolPaths(dir: string, appDataDir: string, platform: NodeJS.Platform): ToolPaths {
  return {
    ffmpeg: join(dir, exe('ffmpeg', platform)),
    ffprobe: join(dir, exe('ffprobe', platform)),
    deno: join(dir, exe('deno', platform)),
    ytDlpBundled: join(dir, exe('yt-dlp', platform)),
    ytDlp: join(appDataDir, 'bin', exe('yt-dlp', platform))
  }
}
