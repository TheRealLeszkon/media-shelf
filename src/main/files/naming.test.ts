import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isWritableDir, moveToUniqueName, removeWorkFiles, sanitizeFileName, workFile } from './naming'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-naming-'))
})
afterEach(() => {
  chmodSync(dir, 0o755)
  rmSync(dir, { recursive: true, force: true })
})

describe('sanitizeFileName', () => {
  it.each([
    ['Song A', 'Song A'],
    ['AC/DC: Back in Black?', 'AC_DC_ Back in Black_'],
    ['a<b>c"d|e*f\\g', 'a_b_c_d_e_f_g'],
    ['tab\there\nnewline', 'tab here newline'],
    ['trailing dots...', 'trailing dots'],
    ['trailing space   ', 'trailing space'],
    ['...hidden', 'hidden'],
    ['CON', '_CON'],
    ['com1.txt', '_com1.txt'],
    ['lpt9', '_lpt9'],
    ['Console', 'Console'],
    ['', 'Untitled'],
    ['???', '___'],
    ['   ', 'Untitled'],
    ['Café — 日本語 🎵', 'Café — 日本語 🎵'],
    ['ctrl\u0001\u001fchars\u007f', 'ctrlchars']
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected)
  })

  it('limits long names by bytes without splitting characters', () => {
    const name = sanitizeFileName('日本'.repeat(200))
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(180)
    expect(name).not.toContain('�')
  })
})

describe('moveToUniqueName', () => {
  it('renames the .part file to the sanitized title', async () => {
    const part = workFile(dir, 'job1', 'mp3')
    writeFileSync(part, 'new')
    const out = await moveToUniqueName(part, dir, 'Song: A', 'mp3')
    expect(out).toBe(join(dir, 'Song_ A.mp3'))
    expect(readdirSync(dir)).toEqual(['Song_ A.mp3'])
  })

  it('adds numbered suffixes instead of overwriting (spec: Name collision)', async () => {
    writeFileSync(join(dir, 'Song A.mp3'), 'original')
    writeFileSync(join(dir, 'Song A (2).mp3'), 'second')
    const part = workFile(dir, 'job2', 'mp3')
    writeFileSync(part, 'new')
    const out = await moveToUniqueName(part, dir, 'Song A', 'mp3')
    expect(out).toBe(join(dir, 'Song A (3).mp3'))
    expect(readFileSync(join(dir, 'Song A.mp3'), 'utf8')).toBe('original')
    expect(readFileSync(join(dir, 'Song A (2).mp3'), 'utf8')).toBe('second')
    expect(readFileSync(out, 'utf8')).toBe('new')
  })

  it('gives concurrent jobs distinct names', async () => {
    const parts = ['a', 'b', 'c'].map((id) => {
      const p = workFile(dir, id, 'mp4')
      writeFileSync(p, id)
      return p
    })
    const outs = await Promise.all(parts.map((p) => moveToUniqueName(p, dir, 'Clip', 'mp4')))
    expect(new Set(outs).size).toBe(3)
    expect(readdirSync(dir).sort()).toEqual(['Clip (2).mp4', 'Clip (3).mp4', 'Clip.mp4'])
  })
})

describe('removeWorkFiles', () => {
  it('removes only the job work files', async () => {
    writeFileSync(join(dir, 'ms-job1.part.webm.part'), '')
    writeFileSync(join(dir, 'ms-job1.mp3.part'), '')
    writeFileSync(join(dir, 'ms-job10.mp3.part'), '')
    writeFileSync(join(dir, 'Song.mp3'), '')
    const removed = await removeWorkFiles(dir, 'job1')
    expect(removed.sort()).toEqual(['ms-job1.mp3.part', 'ms-job1.part.webm.part'])
    expect(readdirSync(dir).sort()).toEqual(['Song.mp3', 'ms-job10.mp3.part'])
  })

  it('tolerates a missing folder', async () => {
    expect(await removeWorkFiles(join(dir, 'nope'), 'x')).toEqual([])
  })
})

describe('isWritableDir', () => {
  it('detects writable, read-only and missing folders', async () => {
    expect(await isWritableDir(dir)).toBe(true)
    expect(await isWritableDir(join(dir, 'missing'))).toBe(false)
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(dir, 0o555)
      expect(await isWritableDir(dir)).toBe(false)
    }
  })
})
