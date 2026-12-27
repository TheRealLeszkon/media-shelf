import type { Connectivity, Result, Settings } from '@shared/types'
import { appError } from '../errors'
import { isWritableDir } from '../files/naming'
import type { NativeAdapters } from '../app/native'
import type { SettingsStore } from './settings-store'

// Settings actions (task 3.3): API key save + validation (deferred while offline, re-checked when back
// online), and the download folder picker with a writability check.

export interface KeyValidator {
  validateKey(key: string): Promise<'valid' | 'invalid' | 'offline' | 'unknown'>
}

export class SettingsService {
  private rechecking: Promise<void> | null = null

  constructor(
    private readonly store: SettingsStore,
    private readonly validator: KeyValidator,
    private readonly native: Pick<NativeAdapters, 'pickFolder'>,
    private readonly connectivity: () => Connectivity,
    private readonly changed: (s: Settings) => void
  ) {}

  async setApiKey(raw: unknown): Promise<Result<Settings, 'invalid_api_key' | 'unknown'>> {
    const key = typeof raw === 'string' ? raw.trim() : ''
    if (!key || key.length > 256 || /\s/.test(key)) return { ok: false, error: appError('invalid_api_key', 'That doesn’t look like a YouTube API key.') }
    let settings: Settings
    try {
      // Store first (encrypted) so the key is kept even if validation can't run now.
      settings = this.store.setApiKey(key, 'unchecked')
    } catch {
      return { ok: false, error: appError('unknown', 'The key couldn’t be stored securely on this computer.') }
    }
    if (this.connectivity() === 'offline') {
      this.changed(settings)
      return { ok: true, value: settings }
    }
    const verdict = await this.validator.validateKey(key)
    if (verdict === 'valid') settings = this.store.setApiKeyStatus('valid')
    else if (verdict === 'invalid') settings = this.store.setApiKeyStatus('invalid')
    this.changed(settings)
    if (verdict === 'invalid') return { ok: false, error: appError('invalid_api_key') }
    // 'offline' / 'unknown': stays 'unchecked' and is re-checked when back online.
    return { ok: true, value: settings }
  }

  clearApiKey(): Settings {
    const s = this.store.clearApiKey()
    this.changed(s)
    return s
  }

  /** Re-validates a key saved while offline. Called when connectivity returns. */
  recheckApiKey(): Promise<void> {
    this.rechecking ??= (async () => {
      try {
        if (this.store.get().apiKeyStatus !== 'unchecked') return
        const key = this.store.getApiKey()
        if (!key) return
        const verdict = await this.validator.validateKey(key)
        if (verdict === 'valid' || verdict === 'invalid') this.changed(this.store.setApiKeyStatus(verdict))
      } finally {
        this.rechecking = null
      }
    })()
    return this.rechecking
  }

  async chooseDownloadFolder(): Promise<Result<Settings | null, 'folder_not_writable'>> {
    const current = this.store.get().downloadFolder
    const picked = await this.native.pickFolder(current)
    if (!picked) return { ok: true, value: null }
    if (!(await isWritableDir(picked))) {
      return { ok: false, error: appError('folder_not_writable', 'media-shelf can’t save files in that folder. Choose another one; the previous folder is still in use.') }
    }
    const s = this.store.setDownloadFolder(picked)
    this.changed(s)
    return { ok: true, value: s }
  }
}
