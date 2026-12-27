import type { ApiKeyStatus, ConversionOutput, MediaFormat, Mp3Bitrate, Mp4MaxHeight, Settings, SettingsPatch } from '@shared/types'
import type { Db } from '../db/database'

/** Encrypts secrets at rest. Production uses Electron safeStorage (design D5). */
export interface Encryptor {
  isAvailable(): boolean
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

const FORMATS: readonly MediaFormat[] = ['mp3', 'mp4']
const BITRATES: readonly Mp3Bitrate[] = [320, 192]
const HEIGHTS: readonly Mp4MaxHeight[] = [1080, 720, 480, 360]
const OUTPUTS: readonly ConversionOutput[] = ['download_folder', 'next_to_original']
const STATUSES: readonly ApiKeyStatus[] = ['missing', 'unchecked', 'valid', 'invalid']

type Key =
  | 'downloadFolder'
  | 'defaultFormat'
  | 'mp3Bitrate'
  | 'mp4MaxHeight'
  | 'historyPaused'
  | 'conversionOutput'
  | 'apiKeyStatus'
  | 'apiKeyEncrypted'
  | 'ytDlpUpdatedAt'
  | 'ytDlpCheckedAt'

export class SettingsStore {
  private cache: Settings | null = null

  constructor(
    private readonly db: Db,
    private readonly opts: { defaultDownloadFolder: string; encryptor: Encryptor }
  ) {}

  private read<T>(key: Key): T | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return undefined
    try {
      return JSON.parse(row.value) as T
    } catch {
      return undefined
    }
  }

  private write(key: Key, value: unknown): void {
    if (value === undefined || value === null) {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    } else {
      this.db
        .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, JSON.stringify(value))
    }
    this.cache = null
  }

  private pick<T>(key: Key, allowed: readonly T[], fallback: T): T {
    const v = this.read<T>(key)
    return v !== undefined && allowed.includes(v) ? v : fallback
  }

  get(): Settings {
    if (this.cache) return { ...this.cache }
    const hasKey = this.read<string>('apiKeyEncrypted') !== undefined
    const settings: Settings = {
      apiKeyStatus: hasKey ? this.pick('apiKeyStatus', STATUSES, 'unchecked') : 'missing',
      downloadFolder: this.read<string>('downloadFolder') ?? this.opts.defaultDownloadFolder,
      defaultFormat: this.pick('defaultFormat', FORMATS, 'mp3'),
      mp3Bitrate: this.pick('mp3Bitrate', BITRATES, 320),
      mp4MaxHeight: this.pick('mp4MaxHeight', HEIGHTS, 1080),
      historyPaused: this.read<boolean>('historyPaused') === true,
      conversionOutput: this.pick('conversionOutput', OUTPUTS, 'download_folder')
    }
    this.cache = settings
    return { ...settings }
  }

  /** Applies a renderer patch. Unknown keys and invalid values are ignored (the renderer is untrusted). */
  update(patch: SettingsPatch): Settings {
    const p = (patch ?? {}) as Record<string, unknown>
    if (FORMATS.includes(p['defaultFormat'] as MediaFormat)) this.write('defaultFormat', p['defaultFormat'])
    if (BITRATES.includes(p['mp3Bitrate'] as Mp3Bitrate)) this.write('mp3Bitrate', p['mp3Bitrate'])
    if (HEIGHTS.includes(p['mp4MaxHeight'] as Mp4MaxHeight)) this.write('mp4MaxHeight', p['mp4MaxHeight'])
    if (typeof p['historyPaused'] === 'boolean') this.write('historyPaused', p['historyPaused'])
    if (OUTPUTS.includes(p['conversionOutput'] as ConversionOutput)) this.write('conversionOutput', p['conversionOutput'])
    return this.get()
  }

  setDownloadFolder(path: string): Settings {
    this.write('downloadFolder', path)
    return this.get()
  }

  /** Stores the key encrypted. Throws if the OS can't encrypt it; plaintext is never written. */
  setApiKey(key: string, status: ApiKeyStatus): Settings {
    if (!this.opts.encryptor.isAvailable()) throw new Error('Secure storage is not available')
    this.write('apiKeyEncrypted', this.opts.encryptor.encrypt(key).toString('base64'))
    this.write('apiKeyStatus', status)
    return this.get()
  }

  getApiKey(): string | null {
    const enc = this.read<string>('apiKeyEncrypted')
    if (!enc) return null
    try {
      return this.opts.encryptor.decrypt(Buffer.from(enc, 'base64'))
    } catch {
      return null
    }
  }

  setApiKeyStatus(status: ApiKeyStatus): Settings {
    if (this.read<string>('apiKeyEncrypted') !== undefined) this.write('apiKeyStatus', status)
    return this.get()
  }

  clearApiKey(): Settings {
    this.write('apiKeyEncrypted', null)
    this.write('apiKeyStatus', null)
    return this.get()
  }

  getToolTimes(): { ytDlpUpdatedAt: number | null; ytDlpCheckedAt: number | null } {
    return { ytDlpUpdatedAt: this.read<number>('ytDlpUpdatedAt') ?? null, ytDlpCheckedAt: this.read<number>('ytDlpCheckedAt') ?? null }
  }

  setToolTimes(times: { ytDlpUpdatedAt?: number; ytDlpCheckedAt?: number }): void {
    if (times.ytDlpUpdatedAt !== undefined) this.write('ytDlpUpdatedAt', times.ytDlpUpdatedAt)
    if (times.ytDlpCheckedAt !== undefined) this.write('ytDlpCheckedAt', times.ytDlpCheckedAt)
  }
}
