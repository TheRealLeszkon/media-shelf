// Packaged-app checks (tasks 2.2, 6.5). Build the bundle first: `npm run build && npx electron-builder --dir`
// (or `npm run test:e2e:packaged`). Skipped when the packaged app is missing.
import { existsSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectYouTubePlaying, launch, NETWORK_TESTS, packagedExecutable, playYouTubeFromHistory, quit, startFixtureServer, type FixtureServer } from './helpers'

test.skip(!existsSync(packagedExecutable()), `packaged app not found at ${packagedExecutable()} (run: npm run build && npx electron-builder --dir)`)

let fixture: FixtureServer
test.beforeEach(async () => {
  fixture = await startFixtureServer({ online: true })
})
test.afterEach(async () => {
  await fixture.close()
})

test('2.2 the packaged window loads from http://127.0.0.1 with Referrer-Policy', async () => {
  const { app, win } = await launch({ fixture, packaged: true })
  try {
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true)
    const url = new URL(win.url())
    expect(url.protocol).toBe('http:')
    expect(url.hostname).toBe('127.0.0.1')
    expect([47831, 47832, 47833]).toContain(Number(url.port))
    const res = await fetch(url, { redirect: 'manual' })
    expect(res.status).toBe(200)
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    // Same header on a built asset, and nothing outside the renderer root is served.
    const script = await win.evaluate(() => document.querySelector<HTMLScriptElement>('script[src]')!.src)
    const asset = await fetch(script)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect((await fetch(new URL('/../package.json', url))).status).not.toBe(200)
    expect(await win.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined')
  } finally {
    await quit(app)
  }
})

test('6.5 packaged smoke: a public embeddable YouTube video reaches PLAYING with no error 153', async () => {
  test.skip(!NETWORK_TESTS, 'needs the network: set MEDIA_SHELF_NETWORK_TESTS=1')
  test.setTimeout(120_000)
  const { app, win } = await launch({ fixture, packaged: true, realNetwork: true })
  try {
    expect(new URL(win.url()).hostname).toBe('127.0.0.1')
    await playYouTubeFromHistory(win)
    await expectYouTubePlaying(win)
    const frame = win.frames().find((f) => f.url().startsWith('https://www.youtube.com/embed/'))!
    expect(new URL(frame.url()).searchParams.get('origin')).toBe(new URL(win.url()).origin)
    const state = await frame.evaluate(() => {
      const p = document.querySelector('#movie_player') as unknown as { getPlayerState?: () => number } | null
      return p?.getPlayerState?.() ?? null
    })
    expect(state).toBe(1) // YT.PlayerState.PLAYING
  } finally {
    await quit(app)
  }
})
