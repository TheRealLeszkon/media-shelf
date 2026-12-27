// App shell, settings and startup (tasks 2.4, 2.6, 2.7, 3.2) against the built app.
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { convertThroughUi, go, launch, makeAudio, quit, section, setDownloadFolder, startFixtureServer, stubOpenDialog, tempDir, type FixtureServer } from './helpers'

const SECTIONS = ['Search', 'Paste', 'Convert', 'Activity', 'Library', 'History', 'Settings'] as const
const HEADINGS: Record<(typeof SECTIONS)[number], RegExp> = {
  Search: /Search YouTube/,
  Paste: /Paste links/,
  Convert: /Convert files/,
  Activity: /Activity/,
  Library: /Library/,
  History: /History/,
  Settings: /Settings/
}

let fixture: FixtureServer
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: true })
})
test.afterEach(async () => {
  await fixture.close()
})

test('2.4 each sidebar item shows its section', async () => {
  const { app, win } = await launch({ fixture })
  try {
    await expect(section(win, 'search')).toBeVisible()
    for (const label of SECTIONS) {
      await go(win, label)
      const nav = win.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: label, exact: true })
      await expect(nav).toHaveAttribute('aria-current', 'page')
      const visible = win.locator('section[data-section]:not([hidden])')
      await expect(visible).toHaveCount(1)
      await expect(visible).toHaveAttribute('data-section', label.toLowerCase())
      if (label === 'Search') await expect(visible.getByRole('searchbox', { name: 'Search YouTube' })).toBeVisible()
      else await expect(visible.getByRole('heading', { level: 1 })).toHaveText(HEADINGS[label])
    }
  } finally {
    await quit(app)
  }
})

test('2.6 Cmd+K focuses search from another section; Space in the search box does not toggle playback', async () => {
  const { app, win } = await launch({ fixture })
  const dir = tempDir('shortcuts')
  try {
    await setDownloadFolder(app, win, join(dir, 'downloads'))
    // A local file to play, so Space has something it could toggle.
    await convertThroughUi(app, win, makeAudio(join(dir, 'tone.wav'), 20), /^MP3 320/)
    await go(win, 'Library')
    await section(win, 'library').getByRole('button', { name: 'Play tone' }).click()
    const video = win.locator('[data-testid="player-host"] video')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true)

    // Cmd/Ctrl+K from Library jumps to Search and focuses the box.
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K')
    await expect(section(win, 'search')).toBeVisible()
    const box = win.getByRole('searchbox', { name: 'Search YouTube' })
    await expect(box).toBeFocused()

    // Space typed into the search box goes into the text, playback keeps going.
    await win.keyboard.type('lofi beats')
    await expect(box).toHaveValue('lofi beats')
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)

    // Space outside a text field toggles playback.
    await box.blur()
    await win.keyboard.press('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  } finally {
    await quit(app)
  }
})

test('2.7 startup metrics appear in Settings after launch', async () => {
  const { app, win } = await launch({ fixture })
  try {
    await go(win, 'Settings')
    const metrics = section(win, 'settings').getByTestId('startup-metrics')
    const values = metrics.locator('dd')
    await expect(values).toHaveCount(2)
    await expect(values.nth(0)).toHaveText(/^\d+ ms$/)
    await expect(values.nth(1)).toHaveText(/^\d+ ms$/)
  } finally {
    await quit(app)
  }
})

test('3.2 download folder setting persists across a restart', async () => {
  const userDataDir = tempDir('persist')
  const folder = join(tempDir('folder'), 'My Downloads')
  const first = await launch({ fixture, userDataDir })
  try {
    await go(first.win, 'Settings')
    const settings = section(first.win, 'settings')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(folder, { recursive: true })
    await stubOpenDialog(first.app, [folder])
    await settings.getByRole('button', { name: 'Choose…' }).click()
    await expect(settings.getByTestId('download-folder')).toHaveText(folder)
  } finally {
    await quit(first.app)
  }

  const second = await launch({ fixture, userDataDir })
  try {
    await go(second.win, 'Settings')
    await expect(section(second.win, 'settings').getByTestId('download-folder')).toHaveText(folder)
  } finally {
    await quit(second.app)
  }
})

test('8.7 Cmd/Ctrl+V on the Paste tab (no text field focused) adds the clipboard links', async () => {
  const { app, win } = await launch({ fixture })
  try {
    await go(win, 'Paste')
    const paste = section(win, 'paste')
    const box = paste.getByLabel('YouTube or Internet Archive links, one per line')
    await expect(box).toHaveValue('')
    const links = 'https://youtu.be/jNQXAC9IVRw\nhttps://archive.org/details/some-item'
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), links)
    // Focus is on the sidebar button, not a text field.
    expect(await win.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V')
    await expect(box).toHaveValue(links)
    // The clipboard-read permission the fallback relies on is granted to the app page itself.
    const state = await win.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })).state)
    expect(state).toBe('granted')
    expect(await win.evaluate(() => navigator.clipboard.readText())).toBe(links)
  } finally {
    await quit(app)
  }
})
