// Full offline session (tasks 4.2, 6.3, 9.3, 12.1) against the built app with networking blocked:
// the connectivity probe fails, and every other outbound request (main, renderer, yt-dlp) hits a refusing proxy.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { Job } from '../src/shared/types'
import { convertThroughUi, go, launch, makeVideo, quit, section, setDownloadFolder, startFixtureServer, tempDir, type FixtureServer } from './helpers'

test.describe.configure({ mode: 'serial' })

let fixture: FixtureServer
let app: ElectronApplication
let win: Page
let work: string

test.beforeAll(async () => {
  fixture = await startFixtureServer({ online: false })
  work = tempDir('offline')
  ;({ app, win } = await launch({ fixture }))
  // Record every job state the renderer is told about, so short-lived states are not missed.
  await win.evaluate(() => {
    const seen: Record<string, string[]> = {}
    ;(window as unknown as { __jobStates: typeof seen }).__jobStates = seen
    window.mediaShelf.on('jobs:changed', (jobs) => {
      for (const j of jobs) {
        const list = (seen[j.id] ??= [])
        if (list[list.length - 1] !== j.state) list.push(j.state)
      }
    })
  })
})

test.afterAll(async () => {
  await quit(app)
  await fixture.close()
})

test('4.2 starts on Library with the Offline indicator when networking is blocked', async () => {
  await expect(section(win, 'library')).toBeVisible()
  await expect(win.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(win.getByTestId('offline-indicator')).toHaveText('Offline')
  await setDownloadFolder(app, win, join(work, 'downloads'))
})

test('4.2 Search shows the offline message', async () => {
  await go(win, 'Search')
  const search = section(win, 'search')
  await expect(search.getByTestId('search-offline')).toBeVisible()
  await expect(search.getByText('Search needs an internet connection.')).toBeVisible()
  // Try again stays offline while the network is blocked.
  await search.getByRole('button', { name: 'Try again' }).click()
  await expect(search.getByTestId('search-offline')).toBeVisible()
  expect(fixture.apiRequests).toEqual([])
})

test('12.1 Paste queues links as waiting for connection', async () => {
  await go(win, 'Paste')
  const paste = section(win, 'paste')
  await expect(paste.getByTestId('paste-offline')).toBeVisible()
  await paste.getByLabel('YouTube or Internet Archive links, one per line').fill('https://youtu.be/jNQXAC9IVRw')
  await paste.getByRole('button', { name: 'Add to queue' }).click()
  await expect(paste.getByTestId('paste-feedback')).toContainText("Added 1 download to the queue. They'll start when the app is back online.")
  await go(win, 'Activity')
  const row = section(win, 'activity').locator('[data-testid="job-row"][data-state="waiting_for_connection"]')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Will start when the app is back online.')
})

test('9.3 a local conversion runs offline and appears in Library as "Local file"', async () => {
  const input = makeVideo(join(work, 'src', 'Offline Clip.avi'), 8)
  await convertThroughUi(app, win, input, /^MP4 compatible/)
  expect(existsSync(join(work, 'downloads', 'Offline Clip.mp4'))).toBe(true)
  await go(win, 'Library')
  const row = section(win, 'library').getByTestId('library-row').filter({ hasText: 'Offline Clip' })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Local file')
  await expect(row).toContainText('MP4')
})

test('6.3 a local file plays via media:// and seeking works offline', async () => {
  await section(win, 'library').getByRole('button', { name: 'Play Offline Clip' }).click()
  const video = win.locator('[data-testid="player-host"] video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentSrc)).toMatch(/^media:\/\/item\//)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true)
  const seek = await video.evaluate(async (v: HTMLVideoElement) => {
    const seekable = v.seekable.length ? v.seekable.end(0) : 0
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('seek timed out')), 10_000)
      v.addEventListener('seeked', () => (clearTimeout(t), resolve()), { once: true })
      v.currentTime = 6
    })
    return { seekable, duration: v.duration, time: v.currentTime }
  })
  expect(seek.duration).toBeGreaterThan(7)
  expect(seek.seekable).toBeGreaterThan(7)
  expect(seek.time).toBeGreaterThanOrEqual(5.9)
  // The protocol answers Range requests with 206 (what makes seeking work).
  const range = await app.evaluate(async ({ net }, src) => {
    const r = await net.fetch(src, { headers: { Range: 'bytes=100-199' } })
    return { status: r.status, length: (await r.arrayBuffer()).byteLength, contentRange: r.headers.get('content-range') }
  }, await video.evaluate((v: HTMLVideoElement) => v.currentSrc))
  expect(range.status).toBe(206)
  expect(range.length).toBe(100)
  expect(range.contentRange).toMatch(/^bytes 100-199\/\d+$/)
  await win.getByRole('button', { name: 'Close player' }).click()
})

test('12.1 History is searchable offline', async () => {
  await go(win, 'History')
  const history = section(win, 'history')
  await expect(history.getByTestId('history-row').first()).toBeVisible()
  await history.getByRole('searchbox', { name: 'Search History' }).fill('Offline Clip')
  const rows = history.getByTestId('history-row')
  await expect(rows.filter({ hasText: 'Offline Clip' }).first()).toBeVisible()
  await expect(rows.filter({ hasText: 'Offline Clip' }).first()).toHaveAttribute('data-type', /conversion|play/)
  await history.getByRole('searchbox', { name: 'Search History' }).fill('zzz-no-such-entry')
  await expect(history.getByTestId('history-no-match')).toBeVisible()
})

test('12.1 restoring connectivity takes the queued download out of waiting_for_connection', async () => {
  const jobs = await win.evaluate(() => window.mediaShelf.invoke('jobs:list'))
  const queued = jobs.find((j: Job) => j.kind === 'download')
  expect(queued?.state).toBe('waiting_for_connection')

  fixture.online = true // the next 5 s probe succeeds
  await expect(win.getByTestId('offline-indicator')).toBeHidden({ timeout: 12_000 })
  await expect
    .poll(async () => (await win.evaluate(() => (window as unknown as { __jobStates: Record<string, string[]> }).__jobStates))[queued!.id] ?? [], { timeout: 15_000 })
    .toEqual(expect.arrayContaining(['running']))
})
