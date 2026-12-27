// YouTube playback in the built app (task 6.1). Needs the real network: set MEDIA_SHELF_NETWORK_TESTS=1.
import { expect, test } from '@playwright/test'
import { expectYouTubePlaying, go, launch, NETWORK_TESTS, playYouTubeFromHistory, quit, startFixtureServer, type FixtureServer } from './helpers'

test.skip(!NETWORK_TESTS, 'needs the network: set MEDIA_SHELF_NETWORK_TESTS=1')

let fixture: FixtureServer
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: true })
})
test.afterEach(async () => {
  await fixture.close()
})

test('6.1 switching sections during YouTube playback does not reload the iframe', async () => {
  test.setTimeout(120_000)
  const { app, win } = await launch({ fixture, realNetwork: true })
  try {
    await playYouTubeFromHistory(win)
    await expectYouTubePlaying(win)
    const host = win.getByTestId('player-host')
    const frame = win.frames().find((f) => f.url().startsWith('https://www.youtube.com/embed/'))!
    expect(frame).toBeTruthy()
    // Mark the iframe element and its document; a reload or a DOM move would lose the document marker.
    await win.locator('iframe.player__iframe').evaluate((el) => ((el as unknown as { __mark: number }).__mark = 1))
    await frame.evaluate(() => ((window as unknown as { __mark: number }).__mark = 42))
    let navigations = 0
    win.on('framenavigated', (f) => {
      if (f === frame) navigations++
    })

    await expect(host).toHaveAttribute('data-mode', 'mini') // started from History; the large player lives in Search
    for (const s of ['Search', 'Library', 'Settings', 'Paste', 'Search', 'Activity'] as const) {
      await go(win, s)
      await expect(host).toHaveAttribute('data-mode', s === 'Search' ? 'large' : 'mini')
      await win.waitForTimeout(300)
    }
    expect(navigations).toBe(0)
    expect(await frame.evaluate(() => (window as unknown as { __mark?: number }).__mark)).toBe(42)
    expect(await win.locator('iframe.player__iframe').evaluate((el) => (el as unknown as { __mark?: number }).__mark)).toBe(1)
    await expect(win.locator('iframe.player__iframe')).toHaveCount(1)
    const t1 = await frame.evaluate(() => document.querySelector('video')!.currentTime)
    await win.waitForTimeout(1500)
    const t2 = await frame.evaluate(() => document.querySelector('video')!.currentTime)
    expect(t2).toBeGreaterThan(t1) // still playing, not restarted
    await expect(host.getByRole('button', { name: 'Pause' })).toBeVisible()
  } finally {
    await quit(app)
  }
})
