import { constants } from 'node:fs'
import { access, link, mkdir, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

// Output naming (task 8.2, design D7): sanitized titles, `.part` work files, atomic no-overwrite rename.

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i
const MAX_NAME_BYTES = 180

/** Makes a title safe as a file name on both macOS and Windows. */
export function sanitizeFileName(title: string, fallback = 'Untitled'): string {
  let name = title
    .normalize('NFC')
    // Characters invalid on Windows plus the path separators of both platforms.
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    // Remaining control characters (0-31, 127) are invalid on Windows and awkward everywhere.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    // Windows strips trailing dots and spaces; leading dots hide files on macOS.
    .replace(/[. ]+$/, '')
    .replace(/^\.+/, '')
  // Keep the name well under the 255-byte limit, cutting on a character boundary.
  while (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) name = Array.from(name).slice(0, -1).join('')
  name = name.trim().replace(/[. ]+$/, '')
  if (!name) name = fallback
  const stem = name.split('.')[0] ?? name
  if (WINDOWS_RESERVED.test(stem.trim())) name = `_${name}`
  return name
}

/** The work-file prefix for a job; every temporary file of the job starts with it, so cleanup is a prefix match. */
export function workPrefix(jobId: string): string {
  return `ms-${jobId}.`
}

export function workFile(dir: string, jobId: string, ext: string): string {
  return join(dir, `${workPrefix(jobId)}${ext}.part`)
}

/** Deletes every work file of a job in `dir`. Never touches other files. */
export async function removeWorkFiles(dir: string, jobId: string): Promise<string[]> {
  const prefix = workPrefix(jobId)
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const removed: string[] = []
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue
    await rm(join(dir, name), { force: true, recursive: true })
    removed.push(name)
  }
  return removed
}

export function candidateName(stem: string, ext: string, n: number): string {
  return n <= 1 ? `${stem}.${ext}` : `${stem} (${n}).${ext}`
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Moves `from` to `<dir>/<title>.<ext>`, adding " (2)", " (3)"... if the name is taken. Never overwrites:
 * a hard link fails if the target exists, so concurrent jobs can't claim the same name. Falls back to an
 * exists-check plus rename on file systems without hard links (e.g. exFAT/FAT32 drives).
 */
export async function moveToUniqueName(from: string, dir: string, title: string, ext: string): Promise<string> {
  const stem = sanitizeFileName(title)
  for (let n = 1; n < 10_000; n++) {
    const target = join(dir, candidateName(stem, ext, n))
    try {
      await link(from, target)
      await unlink(from)
      return target
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EEXIST') continue
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'ENOSYS' || code === 'EISDIR') {
        if (await exists(target)) continue
        await rename(from, target)
        return target
      }
      throw err
    }
  }
  throw new Error(`No free file name for ${basename(from)}`)
}

/** Returns the lowercase extension without the dot. */
export function extOf(path: string): string {
  return extname(path).slice(1).toLowerCase()
}

/** True when the folder exists and a file can be created in it. */
export async function isWritableDir(dir: string): Promise<boolean> {
  try {
    const s = await stat(dir)
    if (!s.isDirectory()) return false
    await access(dir, constants.W_OK)
    // access() is unreliable on Windows ACLs and some network drives; prove it with a real write.
    const probe = join(dir, `.ms-write-test-${process.pid}-${Date.now()}`)
    await writeFile(probe, '')
    await rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

export async function dirExists(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}
