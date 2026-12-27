// Shared helpers for the Playwright Electron e2e suite.
//
// Every launch gets its own temporary userData directory (MEDIA_SHELF_TEST_USER_DATA) and, unless a test opts
// into the real network, a local fixture server that plays three roles through the test-only hooks in
// src/main/app/test-hooks.ts:
//   - connectivity probe (/generate_204): answers 204 when `online`, drops the connection otherwise
//   - YouTube Data API (/youtube/v3/search, /youtube/v3/videos): recorded responses
//   - HTTP proxy for every other request (main process, renderer and the yt-dlp children): refuses with 502,
//     so nothing reaches the internet and nothing is mistaken for a working connection

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'

export const ROOT = resolve(import.meta.dirname, '..')
const FIXTURES = join(ROOT, 'src/main/youtube/__fixtures__')

export const NETWORK_TESTS = !!process.env['MEDIA_SHELF_NETWORK_TESTS']

export function binDir(): string {
  return process.env['MEDIA_SHELF_BIN_DIR'] ?? join(ROOT, 'resources/bin', `${process.platform}-${process.arch}`)
}

export function packagedExecutable(): string {
  if (process.platform === 'darwin') return join(ROOT, `dist/mac-${process.arch}/media-shelf.app/Contents/MacOS/media-shelf`)
  if (process.platform === 'win32') return join(ROOT, 'dist/win-unpacked/media-shelf.exe')
  return join(ROOT, 'dist/linux-unpacked/media-shelf')
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `media-shelf-e2e-${prefix}-`))
}

// ----- fixture server -----

export interface FixtureServer {
  url: string
  hostPort: string
  online: boolean
  apiRequests: string[]
  close(): Promise<void>
}

export async function startFixtureServer(opts: { online?: boolean } = {}): Promise<FixtureServer> {
  const json = (name: string) => readFileSync(join(FIXTURES, name))
  const state = { online: opts.online ?? false, apiRequests: [] as string[] }
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture')
    // Absolute-form request line = a proxied plain-HTTP request: refuse it.
    if (/^https?:\/\//.test(req.url ?? '')) {
      res.writeHead(502).end()
      return
    }
    if (url.pathname === '/generate_204') {
      if (state.online) res.writeHead(204).end()
      else req.socket.destroy()
      return
    }
    if (url.pathname.startsWith('/youtube/v3/')) {
      state.apiRequests.push(url.pathname + url.search)
      if (!state.online) {
        req.socket.destroy()
        return
      }
      const body = url.pathname.endsWith('/search') ? json('search-list.json') : url.pathname.endsWith('/videos') ? json('videos-list.json') : null
      if (!body) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(body)
      return
    }
    res.writeHead(404).end()
  })
  // HTTPS through the proxy (CONNECT): refuse.
  server.on('connect', (_req, socket) => {
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    hostPort: `127.0.0.1:${port}`,
    get online() {
      return state.online
    },
    set online(v: boolean) {
      state.online = v
    },
    apiRequests: state.apiRequests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections()
        server.close(() => r())
      })
  }
}

// ----- launching -----

export interface LaunchOptions {
  userDataDir?: string
  /** Fixture server for probe/API/proxy. Omit with `realNetwork` to use the real internet. */
  fixture?: FixtureServer
  realNetwork?: boolean
  packaged?: boolean
}

export interface LaunchedApp {
  app: ElectronApplication
  win: Page
  userDataDir: string
}

export async function launch(opts: LaunchOptions = {}): Promise<LaunchedApp> {
  const userDataDir = opts.userDataDir ?? tempDir('userdata')
  const env: Record<string, string> = { ...(process.env as Record<string, string>), MEDIA_SHELF_TEST_USER_DATA: userDataDir }
  delete env['ELECTRON_RENDERER_URL']
  if (opts.fixture) {
    env['MEDIA_SHELF_TEST_PROBE_URL'] = `${opts.fixture.url}/generate_204`
    env['MEDIA_SHELF_TEST_YOUTUBE_API'] = `${opts.fixture.url}/youtube/v3`
    if (!opts.realNetwork) {
      env['MEDIA_SHELF_TEST_PROXY'] = opts.fixture.hostPort
      // yt-dlp (spawned by the job runner) honours the standard proxy variables.
      env['HTTPS_PROXY'] = env['HTTP_PROXY'] = env['https_proxy'] = env['http_proxy'] = `http://${opts.fixture.hostPort}`
      env['NO_PROXY'] = env['no_proxy'] = '127.0.0.1,localhost'
    }
  }
  const app = opts.packaged
    ? await electron.launch({ executablePath: packagedExecutable(), args: [], env })
    : await electron.launch({ args: ['.'], cwd: ROOT, env })
  const win = await app.firstWindow()
  await expect(win.locator('.sidebar')).toBeVisible({ timeout: 20_000 })
  return { app, win, userDataDir }
}

/** Closes the app; if jobs are running, answers the quit confirmation with "Quit". */
export async function quit(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
  // app.close() can hang after a YouTube iframe has played; never let that stall the suite.
  const pid = app.process().pid
  const closed = await Promise.race([
    app.close().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000))
  ])
  if (!closed && pid) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

// ----- main-process stubs for native dialogs (never driven in tests) -----

export async function stubOpenDialog(app: ElectronApplication, filePaths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof dialog.showOpenDialog
  }, filePaths)
}

/** Points the download folder at `dir` through the real settings:chooseDownloadFolder path (picker stubbed). */
export async function setDownloadFolder(app: ElectronApplication, win: Page, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  await stubOpenDialog(app, [dir])
  const r = await win.evaluate(() => window.mediaShelf.invoke('settings:chooseDownloadFolder'))
  expect(r.ok && r.value?.downloadFolder).toBe(dir)
}

// ----- UI helpers -----

export function section(win: Page, id: string) {
  return win.locator(`section[data-section="${id}"]`)
}

export async function go(win: Page, label: string): Promise<void> {
  await win.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: label, exact: true }).click()
  await expect(section(win, label.toLowerCase())).toBeVisible()
}

/** Converts a file through the Convert section (file picker stubbed) and waits for it to complete. */
export async function convertThroughUi(
  app: ElectronApplication,
  win: Page,
  inputPath: string,
  presetLabel: RegExp | string,
  opts: { waitFor?: 'completed' | 'running' } = {}
): Promise<void> {
  await go(win, 'Convert')
  const convert = section(win, 'convert')
  await stubOpenDialog(app, [inputPath])
  await convert.getByRole('button', { name: 'Choose files…' }).click()
  await expect(convert.getByRole('list', { name: 'Files to convert' })).toBeVisible({ timeout: 15_000 })
  await convert.getByRole('radio', { name: presetLabel }).check({ force: true }) // the card's label covers the input
  await convert.getByRole('button', { name: /^Convert 1 file$/ }).click()
  await expect(convert.getByText(/Added 1 conversion to Activity/)).toBeVisible()
  const want = opts.waitFor ?? 'completed'
  await go(win, 'Activity')
  await expect(section(win, 'activity').locator(`[data-testid="job-row"][data-state="${want}"]`).first()).toBeVisible({ timeout: 90_000 })
}

// ----- media fixtures -----

export function ffmpeg(args: string[]): void {
  execFileSync(join(binDir(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
}

/** A short H.264/AAC test video. */
export function makeVideo(path: string, seconds = 6, size = '320x240'): string {
  mkdirSync(resolve(path, '..'), { recursive: true })
  ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-shortest', path
  ])
  return path
}

/** A large 1080p source so a conversion keeps running for several seconds. */
export function makeLargeVideo(path: string, seconds = 120): string {
  mkdirSync(resolve(path, '..'), { recursive: true })
  ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=1920x1080:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'mpeg4', '-q:v', '10', '-c:a', 'aac', '-shortest', path
  ])
  return path
}

export function makeAudio(path: string, seconds = 5): string {
  mkdirSync(resolve(path, '..'), { recursive: true })
  ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=330:duration=${seconds}`, '-c:a', 'pcm_s16le', path])
  return path
}

export function removeDir(path: string): void {
  if (existsSync(path)) rmSync(path, { recursive: true, force: true })
}

// ----- YouTube playback (no Data API key needed: the player is driven from a History replay entry) -----

/** Public, embeddable test video ("Me at the zoo"). */
export const YT_TEST_VIDEO = 'jNQXAC9IVRw'

/** Seeds a play entry through the regular history:recordPlay IPC and replays it from History. */
export async function playYouTubeFromHistory(win: Page, videoId = YT_TEST_VIDEO, title = 'Me at the zoo'): Promise<void> {
  await win.evaluate(([id, t]) => window.mediaShelf.invoke('history:recordPlay', { media: 'youtube', videoId: id!, title: t! }), [videoId, title])
  await go(win, 'History')
  await section(win, 'history').getByTestId('history-row').filter({ hasText: title }).getByTitle('Play again').first().click()
}

/** Resolves once the IFrame API reports PLAYING (the shell's Play button flips to Pause) and the video advances. */
export async function expectYouTubePlaying(win: Page): Promise<void> {
  const host = win.getByTestId('player-host')
  await expect(host).toHaveAttribute('data-media', 'youtube')
  await expect(host.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 45_000 })
  await expect(host.locator('.player__overlay')).toHaveCount(0) // no error 153 / not-embeddable / unavailable overlay
  const frame = win.frameLocator('iframe.player__iframe')
  await expect.poll(() => frame.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(0.5)
  await expect(frame.locator('.ytp-error')).toHaveCount(0)
}
