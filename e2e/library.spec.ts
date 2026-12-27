// Library actions (task 10.2) against the built app, networking blocked: Show in Finder/Explorer and
// Delete file (to the Trash / Recycle Bin) with confirmation.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { convertThroughUi, go, launch, makeAudio, quit, section, setDownloadFolder, startFixtureServer, tempDir, type FixtureServer } from './helpers'

let fixture: FixtureServer
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: false })
})
test.afterEach(async () => {
  await fixture.close()
})

test('10.2 Show in Finder reveals the file and Delete file moves it to the Trash', async () => {
  const work = tempDir('library')
  const downloads = join(work, 'downloads')
  const stamp = Date.now().toString(36)
  const title = `Trash Me ${stamp}`
  const { app, win } = await launch({ fixture })
  try {
    await setDownloadFolder(app, win, downloads)
    await convertThroughUi(app, win, makeAudio(join(work, 'src', `${title}.wav`), 3), /^MP3 320/)
    const file = join(downloads, `${title}.mp3`)
    expect(existsSync(file)).toBe(true)

    await go(win, 'Library')
    const library = section(win, 'library')
    const row = library.getByTestId('library-row').filter({ hasText: title })
    await expect(row).toHaveCount(1)

    // Show in Finder / Explorer: the shell call is recorded instead of opening a Finder window during the run.
    await app.evaluate(({ shell }) => {
      const calls: string[] = []
      ;(globalThis as unknown as { __revealed: string[] }).__revealed = calls
      shell.showItemInFolder = (p: string) => void calls.push(p)
    })
    await row.getByRole('button', { name: process.platform === 'win32' ? 'Show in Explorer' : 'Show in Finder' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __revealed: string[] }).__revealed)).toEqual([file])

    // Delete file: confirm, then the real shell.trashItem moves it out of the folder and the row goes away.
    await row.getByRole('button', { name: 'Delete file' }).click()
    const dialog = win.getByRole('dialog', { name: `Delete “${title}”?` })
    await expect(dialog).toContainText(process.platform === 'win32' ? 'Recycle Bin' : 'Trash')
    await dialog.getByRole('button', { name: 'Delete file' }).click()
    await expect(row).toHaveCount(0)
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(downloads)).not.toContain(`${title}.mp3`)

    if (process.platform === 'darwin') {
      // Best effort: confirm it landed in the user's Trash, then clean it up.
      const trash = join(homedir(), '.Trash')
      try {
        const trashed = readdirSync(trash).filter((n) => n.startsWith(title))
        expect(trashed.length).toBeGreaterThan(0)
        for (const n of trashed) rmSync(join(trash, n), { force: true })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err // ~/.Trash unreadable without Full Disk Access
      }
    }
  } finally {
    await quit(app)
  }
})
