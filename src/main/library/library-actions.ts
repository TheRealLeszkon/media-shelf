import { stat } from 'node:fs/promises'
import type { LibraryItem, Result } from '@shared/types'
import { appError } from '../errors'
import { extOf } from '../files/naming'
import type { NativeAdapters } from '../app/native'
import type { LibraryStore } from './library-store'
import { MIME } from './media-protocol'

// Library file actions (tasks 10.2, 10.3): Show in Finder/Explorer, Delete to Trash/Recycle Bin, missing
// detection for rows on screen, Locate… and Remove from library. All file checks are async.

async function isFile(path: string): Promise<{ size: number } | null> {
  try {
    const s = await stat(path)
    return s.isFile() ? { size: s.size } : null
  } catch {
    return null
  }
}

export class LibraryActions {
  constructor(
    private readonly library: LibraryStore,
    private readonly native: Pick<NativeAdapters, 'trashItem' | 'showItemInFolder' | 'pickFiles'>,
    private readonly changed: () => void
  ) {}

  async checkMissing(ids: string[]): Promise<Array<{ id: string; missing: boolean }>> {
    if (!Array.isArray(ids)) return []
    const rows = this.library.pathsFor(ids.filter((i) => typeof i === 'string'))
    const results = await Promise.all(
      rows.map(async (r) => {
        const missing = (await isFile(r.path)) === null
        if (missing !== r.missing) this.library.setMissing(r.id, missing)
        return { id: r.id, missing, changed: missing !== r.missing }
      })
    )
    if (results.some((r) => r.changed)) this.changed()
    return results.map(({ id, missing }) => ({ id, missing }))
  }

  async locate(id: string): Promise<Result<LibraryItem | null, 'not_found' | 'unsupported_file'>> {
    const item = this.library.get(id)
    if (!item) return { ok: false, error: appError('not_found') }
    const [picked] = await this.native.pickFiles({ multi: false, extensions: [item.format], title: `Locate “${item.title}”` })
    if (!picked) return { ok: true, value: null }
    const ext = extOf(picked)
    const file = await isFile(picked)
    const sameKind = (MIME[ext] ?? '').startsWith(item.kind === 'audio' ? 'audio/' : 'video/') || ext === item.format
    if (!file || !sameKind) return { ok: false, error: appError('unsupported_file', 'That file isn’t the same kind of media as the Library entry.') }
    const updated = this.library.relocate(id, picked, file.size)
    this.changed()
    return { ok: true, value: updated }
  }

  remove(id: string): void {
    if (this.library.remove(String(id))) this.changed()
  }

  async deleteFile(id: string): Promise<Result<void, 'file_missing' | 'not_found' | 'unknown'>> {
    const item = this.library.get(id)
    if (!item) return { ok: false, error: appError('not_found') }
    if (!(await isFile(item.path))) {
      this.library.setMissing(id, true)
      this.changed()
      return { ok: false, error: appError('file_missing') }
    }
    try {
      await this.native.trashItem(item.path)
    } catch {
      return { ok: false, error: appError('unknown', 'The file couldn’t be moved to the Trash.') }
    }
    this.library.remove(id)
    this.changed()
    return { ok: true, value: undefined }
  }

  async showInFolder(id: string): Promise<Result<void, 'file_missing' | 'not_found'>> {
    const item = this.library.get(id)
    if (!item) return { ok: false, error: appError('not_found') }
    if (!(await isFile(item.path))) {
      this.library.setMissing(id, true)
      this.changed()
      return { ok: false, error: appError('file_missing') }
    }
    this.native.showItemInFolder(item.path)
    return { ok: true, value: undefined }
  }
}
