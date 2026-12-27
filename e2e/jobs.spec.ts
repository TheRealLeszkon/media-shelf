// Job queue (tasks 7.2, 7.3) against the built app, networking blocked.
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Job } from '../src/shared/types'
import { convertThroughUi, go, launch, makeLargeVideo, quit, section, setDownloadFolder, startFixtureServer, tempDir, type FixtureServer } from './helpers'

let fixture: FixtureServer
let bigVideo: string

test.beforeAll(async () => {
  // ~150 MB 1080p source: an MP4 conversion of it runs for several seconds.
  bigVideo = makeLargeVideo(join(tempDir('jobs-src'), 'Big Source.mp4'), 120)
})
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: false })
})
test.afterEach(async () => {
  await fixture.close()
})

test('7.2 quitting with running and waiting jobs keeps them queued and they resume after reopening', async () => {
  test.setTimeout(240_000)
  const userDataDir = tempDir('requeue')
  const downloads = join(tempDir('requeue-dl'), 'downloads')
  const first = await launch({ fixture, userDataDir })
  let conversionId: string
  let downloadId: string
  try {
    await setDownloadFolder(first.app, first.win, downloads)
    // A download held while offline...
    await go(first.win, 'Paste')
    await section(first.win, 'paste').getByLabel('YouTube or Internet Archive links, one per line').fill('https://www.youtube.com/watch?v=jNQXAC9IVRw')
    await section(first.win, 'paste').getByRole('button', { name: 'Add to queue' }).click()
    // ...and a conversion that is still running when we quit.
    await convertThroughUi(first.app, first.win, bigVideo, /^MP4 compatible/, { waitFor: 'running' })
    const jobs: Job[] = await first.win.evaluate(() => window.mediaShelf.invoke('jobs:list'))
    conversionId = jobs.find((j) => j.kind === 'conversion')!.id
    downloadId = jobs.find((j) => j.kind === 'download')!.id
    expect(jobs.find((j) => j.id === conversionId)?.state).toBe('running')
    expect(jobs.find((j) => j.id === downloadId)?.state).toBe('waiting_for_connection')
  } finally {
    await quit(first.app) // answers the "still running. Quit anyway?" confirmation with Quit
  }

  const second = await launch({ fixture, userDataDir })
  try {
    await go(second.win, 'Activity')
    const activity = section(second.win, 'activity')
    await expect(activity.getByTestId('job-row')).toHaveCount(2)
    await expect(activity.locator('[data-testid="job-row"][data-state="waiting_for_connection"]')).toContainText('Will start when the app is back online.')
    // The interrupted conversion restarts by itself and finishes.
    await expect(activity.locator('[data-testid="job-row"]').filter({ hasText: 'Big Source' })).toHaveAttribute('data-state', /running|completed/, { timeout: 30_000 })
    await expect(activity.locator('[data-testid="job-row"]').filter({ hasText: 'Big Source' })).toHaveAttribute('data-state', 'completed', { timeout: 150_000 })
    const jobs: Job[] = await second.win.evaluate(() => window.mediaShelf.invoke('jobs:list'))
    expect(jobs.find((j) => j.id === downloadId)?.state).toBe('waiting_for_connection')
    expect(jobs.find((j) => j.id === conversionId)?.outputPath).toBe(join(downloads, 'Big Source.mp4'))
  } finally {
    await quit(second.app)
  }
})

test('7.3 no renderer long task exceeds 50 ms while a conversion reports progress and the user switches sections and types', async () => {
  test.setTimeout(180_000)
  const { app, win } = await launch({ fixture })
  try {
    await setDownloadFolder(app, win, join(tempDir('longtask-dl'), 'downloads'))
    // Let startup work (chunk prefetch, first renders) settle before measuring.
    await win.waitForTimeout(1500)
    await convertThroughUi(app, win, bigVideo, /^MP4 compatible/, { waitFor: 'running' })

    expect(await win.evaluate(() => PerformanceObserver.supportedEntryTypes)).toContain('longtask')
    await win.evaluate(() => {
      const w = window as unknown as { __longTasks: number[]; __progressEvents: number }
      w.__longTasks = []
      w.__progressEvents = 0
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__longTasks.push(e.duration)
      }).observe({ type: 'longtask' })
      window.mediaShelf.on('jobs:changed', () => w.__progressEvents++)
    })

    const sections = ['Search', 'Paste', 'Convert', 'Activity', 'Library', 'History', 'Settings'] as const
    const started = Date.now()
    for (let round = 0; Date.now() - started < 8000; round++) {
      for (const s of sections) {
        await go(win, s)
        if (s === 'Library') await section(win, 'library').getByRole('searchbox', { name: 'Search Library' }).pressSequentially(`big ${round}`, { delay: 15 })
        if (s === 'History') await section(win, 'history').getByRole('searchbox', { name: 'Search History' }).pressSequentially(`conv ${round}`, { delay: 15 })
        if (s === 'Search') await section(win, 'search').getByRole('searchbox', { name: 'Search YouTube' }).pressSequentially(`query ${round}`, { delay: 15 })
      }
    }

    const { longTasks, progressEvents } = await win.evaluate(() => {
      const w = window as unknown as { __longTasks: number[]; __progressEvents: number }
      return { longTasks: w.__longTasks, progressEvents: w.__progressEvents }
    })
    const jobs: Job[] = await win.evaluate(() => window.mediaShelf.invoke('jobs:list'))
    const conversion = jobs.find((j) => j.kind === 'conversion')!
    console.log(`7.3: ${progressEvents} jobs:changed events, long tasks: ${JSON.stringify(longTasks.map((d) => Math.round(d)))}`)
    expect(progressEvents).toBeGreaterThan(8) // progress kept flowing during the measurement
    expect(Math.max(0, ...longTasks)).toBeLessThanOrEqual(50)
    await win.evaluate((id) => window.mediaShelf.invoke('jobs:cancel', id), conversion.id)
  } finally {
    await quit(app)
  }
})
