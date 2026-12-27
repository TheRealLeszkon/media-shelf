// Search → Download (task 8.8) against the built app. The YouTube Data API is served by the local fixture
// server (recorded search.list / videos.list responses) through MEDIA_SHELF_TEST_YOUTUBE_API, with a fake key.
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { go, launch, quit, section, setDownloadFolder, startFixtureServer, tempDir, type FixtureServer } from './helpers'

const FAKE_KEY = 'AIzaSyE2E-fake-key-0000000000000000000'

let fixture: FixtureServer
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: true })
})
test.afterEach(async () => {
  await fixture.close()
})

test('8.8 the Download button on a search result queues it in Activity', async () => {
  const { app, win } = await launch({ fixture })
  try {
    await setDownloadFolder(app, win, join(tempDir('search-dl'), 'downloads'))
    // Save the (fake) key in Settings; it is validated against the fixture API.
    await go(win, 'Settings')
    const settings = section(win, 'settings')
    await settings.getByRole('textbox', { name: 'API key' }).fill(FAKE_KEY)
    await settings.getByRole('button', { name: 'Save key' }).click()
    await expect(settings.getByTestId('key-status')).toHaveText('Key saved and working.')
    expect(fixture.apiRequests.some((r) => r.startsWith('/youtube/v3/videos?') && r.includes(`key=${FAKE_KEY}`))).toBe(true)

    // Search.
    await go(win, 'Search')
    const search = section(win, 'search')
    await search.getByRole('searchbox', { name: 'Search YouTube' }).fill('lofi')
    await search.getByRole('searchbox', { name: 'Search YouTube' }).press('Enter')
    const results = search.getByTestId('search-result')
    await expect(results.first()).toBeVisible()
    expect(await results.count()).toBeGreaterThan(1)
    const second = results.nth(1)
    const title = (await second.locator('.result__title').textContent())!.trim()
    expect(title).toMatch(/1 A\.M Study Session/)

    // Download → Queued, and the job shows up in Activity with the result's title and the default format.
    const format = await win.evaluate(() => window.mediaShelf.invoke('settings:get').then((s) => s.defaultFormat))
    await second.getByRole('button', { name: `Download: ${title}` }).click()
    await expect(second.getByRole('button', { name: `Queued: ${title}` })).toBeDisabled()
    await go(win, 'Activity')
    const row = section(win, 'activity').getByTestId('job-row').filter({ hasText: title })
    await expect(row).toHaveCount(1)
    const jobs = await win.evaluate(() => window.mediaShelf.invoke('jobs:list'))
    expect(jobs).toEqual([expect.objectContaining({ kind: 'download', source: 'youtube', title, format })])
  } finally {
    await quit(app)
  }
})
