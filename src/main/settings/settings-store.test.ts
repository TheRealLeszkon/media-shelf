import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../db/database'
import { SettingsStore, type Encryptor } from './settings-store'

/** Reversible fake standing in for safeStorage: it must never write the plaintext. */
export const fakeEncryptor: Encryptor = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
  decrypt: (b) => {
    const t = b.toString()
    if (!t.startsWith('enc:')) throw new Error('bad')
    return Buffer.from(t.slice(4), 'hex').toString()
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function store(db = openDatabase(':memory:')) {
  return new SettingsStore(db, { defaultDownloadFolder: '/Users/me/Downloads', encryptor: fakeEncryptor })
}

describe('SettingsStore', () => {
  it('has spec defaults (Downloads folder, MP3 320, 1080p, history on)', () => {
    expect(store().get()).toEqual({
      apiKeyStatus: 'missing',
      downloadFolder: '/Users/me/Downloads',
      defaultFormat: 'mp3',
      mp3Bitrate: 320,
      mp4MaxHeight: 1080,
      historyPaused: false,
      conversionOutput: 'download_folder'
    })
  })

  it('applies valid patches and ignores invalid values or unknown keys', () => {
    const s = store()
    const next = s.update({ defaultFormat: 'mp4', mp3Bitrate: 192, mp4MaxHeight: 720, historyPaused: true, conversionOutput: 'next_to_original' })
    expect(next).toMatchObject({ defaultFormat: 'mp4', mp3Bitrate: 192, mp4MaxHeight: 720, historyPaused: true, conversionOutput: 'next_to_original' })
    const after = s.update({ defaultFormat: 'wav', mp3Bitrate: 64, historyPaused: 'yes', downloadFolder: '/etc' } as never)
    expect(after).toEqual(next)
  })

  it('persists across restarts (spec: Restart keeps settings)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ms-settings-'))
    dirs.push(dir)
    const file = join(dir, 'db.sqlite')
    const db = openDatabase(file)
    store(db).setDownloadFolder('/Volumes/External/Media')
    store(db).update({ defaultFormat: 'mp4' })
    db.close()
    const reopened = store(openDatabase(file)).get()
    expect(reopened.downloadFolder).toBe('/Volumes/External/Media')
    expect(reopened.defaultFormat).toBe('mp4')
  })

  it('stores the API key encrypted, never in plaintext', () => {
    const db = openDatabase(':memory:')
    const s = store(db)
    expect(s.setApiKey('AIzaSecretKey123', 'valid').apiKeyStatus).toBe('valid')
    expect(s.getApiKey()).toBe('AIzaSecretKey123')
    const raw = (db.prepare('SELECT value FROM settings').all() as { value: string }[]).map((r) => r.value).join('\n')
    expect(raw).not.toContain('AIzaSecretKey123')
    expect(s.clearApiKey().apiKeyStatus).toBe('missing')
    expect(s.getApiKey()).toBeNull()
  })

  it('refuses to store a key when secure storage is unavailable', () => {
    const s = new SettingsStore(openDatabase(':memory:'), {
      defaultDownloadFolder: '/d',
      encryptor: { ...fakeEncryptor, isAvailable: () => false }
    })
    expect(() => s.setApiKey('k', 'valid')).toThrow()
    expect(s.get().apiKeyStatus).toBe('missing')
  })

  it('only tracks key status while a key exists', () => {
    const s = store()
    expect(s.setApiKeyStatus('valid').apiKeyStatus).toBe('missing')
    s.setApiKey('k', 'unchecked')
    expect(s.setApiKeyStatus('invalid').apiKeyStatus).toBe('invalid')
  })
})
