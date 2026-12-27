import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  utilityProcess
} from 'electron'
import type { Platform } from '@shared/types'
import type { NativeAdapters } from './app/native'
import { isAllowedExternalUrl } from './app/open-external'
import { isPermissionAllowed } from './app/permissions'
import { QuitGuard } from './app/quit-guard'
import { StartupMetricsRecorder } from './app/startup-metrics'
import { readTestHooks } from './app/test-hooks'
import { rendererRoot, startStaticServer, type StaticServer } from './app/static-server'
import { titleBarOverlay, THEME, windowOptions } from './app/window'
import { ConnectivityMonitor, httpProbe, STARTUP_PROBE_TIMEOUT_MS } from './connectivity/monitor'
import { openDatabase, type Db } from './db/database'
import { probe } from './jobs/executors'
import { HistoryStore } from './history/history-store'
import { createHandlers } from './ipc/handlers'
import { EventSink, registerInvokeHandlers, trustedOrigins } from './ipc/register'
import { JobService } from './jobs/job-service'
import { RunnerSupervisor, type ChildLike } from './jobs/runner-supervisor'
import { LibraryActions } from './library/library-actions'
import { LibraryStore } from './library/library-store'
import { handleMediaRequest, isAllowedMediaInitiator, MEDIA_SCHEME } from './library/media-protocol'
import { ThumbnailCache } from './library/thumbnails'
import { LinkService } from './links/link-service'
import { archiveItemUrl } from './links/parse'
import { trackedFetch, type FetchFn } from './net/errors'
import { SettingsService } from './settings/settings-service'
import { SettingsStore, type Encryptor } from './settings/settings-store'
import { binDir, toolPaths } from './tools/paths'
import { captureWithError } from './tools/proc'
import { ToolsService } from './tools/tools-service'
import { ffmpegVersion, ytDlpVersion } from './tools/versions'
import { YtDlpUpdater } from './tools/ytdlp-updater'
import { buildPlaylistArgs } from './ytdlp/ytdlp'
import { SearchService, YouTubeClient } from './youtube/search-client'

// Main process composition root (design D1, D2, D4, D10, D11). Heavy work lives in the job runner;
// everything here is either a quick indexed SQLite call or asynchronous I/O.

const launchedAt = performance.timeOrigin
const platform = process.platform
const isDev = !!process.env['ELECTRON_RENDERER_URL']
// Test-only overrides (inert unless their MEDIA_SHELF_TEST_* env vars are set); see app/test-hooks.ts.
const testHooks = readTestHooks(process.env)
if (testHooks.userDataDir) app.setPath('userData', testHooks.userDataDir)

protocol.registerSchemesAsPrivileged([
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void app.whenReady().then(main)
}

let mainWindow: BrowserWindow | null = null
app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

const encryptor: Encryptor = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (s) => safeStorage.encryptString(s),
  decrypt: (b) => safeStorage.decryptString(b)
}

function rendererPlatform(): Platform {
  return platform === 'win32' ? 'win32' : 'darwin'
}

async function main(): Promise<void> {
  const userData = app.getPath('userData')
  const db: Db = openDatabase(join(userData, 'media-shelf.db'))
  const metrics = new StartupMetricsRecorder(db, launchedAt)
  metrics.begin()

  const events = new EventSink()
  const settingsStore = new SettingsStore(db, { defaultDownloadFolder: app.getPath('downloads'), encryptor })
  const library = new LibraryStore(db)
  const history = new HistoryStore(db, () => settingsStore.get().historyPaused)

  // Connectivity (D8): real request failures go offline; probes every 5 s while offline.
  if (testHooks.proxy) await session.defaultSession.setProxy({ proxyRules: testHooks.proxy })
  const rawFetch: FetchFn = (input, init) => net.fetch(input, init)
  const probeUrl = testHooks.probeUrl ?? undefined
  const connectivity = new ConnectivityMonitor(httpProbe(rawFetch, undefined, probeUrl), {
    startupProbe: httpProbe(rawFetch, STARTUP_PROBE_TIMEOUT_MS, probeUrl)
  })
  const fetchTracked = trackedFetch(rawFetch, connectivity)
  void connectivity.start()

  const thumbnails = new ThumbnailCache(db, join(userData, 'thumbnails'), fetchTracked)
  const youtube = new YouTubeClient(fetchTracked, testHooks.youtubeApiBase ?? undefined)

  // Tools (D6).
  const tools = toolPaths(
    binDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath(), platform, arch: process.arch, env: process.env }),
    userData,
    platform
  )
  let playlistRuns = 0
  let jobs: JobService | null = null
  const updater = new YtDlpUpdater({
    binPath: tools.ytDlp,
    bundledPath: tools.ytDlpBundled,
    fetchFn: fetchTracked,
    platform,
    arch: process.arch,
    getVersion: ytDlpVersion,
    isIdle: () => (jobs?.ytDlpIdle ?? true) && playlistRuns === 0
  })
  let copyReady: Promise<void> | null = null
  const ensureYtDlp = () => (copyReady ??= updater.ensureCopy().catch((err) => console.error('yt-dlp copy failed', err)))
  const ytDlpBin = () => (existsSync(tools.ytDlp) ? tools.ytDlp : tools.ytDlpBundled)

  const toolsService = new ToolsService({
    settings: settingsStore,
    updater,
    connectivity: () => connectivity.state,
    ytDlpVersion: async () => ytDlpVersion(ytDlpBin()),
    ffmpegVersion: () => ffmpegVersion(tools.ffmpeg),
    changed: (info) => events.emit('tools:changed', info)
  })

  const links = new LinkService({
    listPlaylist: async (url) => {
      await ensureYtDlp()
      playlistRuns++
      try {
        return await captureWithError(ytDlpBin(), buildPlaylistArgs(url, tools.ffmpeg, tools.deno), 90_000)
      } finally {
        playlistRuns--
      }
    },
    fetchFn: fetchTracked,
    connectivity: () => connectivity.state,
    reportOffline: () => connectivity.reportFailure()
  })

  const settings = new SettingsService(settingsStore, youtube, { pickFolder: (d) => nativeAdapters.pickFolder(d) }, () => connectivity.state, (s) =>
    events.emit('settings:changed', s)
  )

  jobs = new JobService({
    db,
    settings: settingsStore,
    library,
    history,
    thumbnails,
    connectivity: () => connectivity.state,
    resolvePlaylist: (id) => links.resolvePlaylist(id),
    archiveInfo: (archiveId, format) => links.archiveInfo({ input: archiveItemUrl(archiveId), kind: 'archive_item', url: archiveItemUrl(archiveId), archiveId }, format),
    updateYtDlp: () => toolsService.updateForRetry(),
    emit: {
      jobs: (list) => events.emit('jobs:changed', list),
      library: () => events.emit('library:changed'),
      history: () => events.emit('history:changed')
    }
  })
  const jobService = jobs

  const search = new SearchService({
    db,
    client: youtube,
    getApiKey: () => settingsStore.getApiKey(),
    getKeyStatus: () => settingsStore.get().apiKeyStatus,
    onKeyStatus: (status) => {
      const before = settingsStore.get().apiKeyStatus
      const after = settingsStore.setApiKeyStatus(status)
      if (before !== after.apiKeyStatus) events.emit('settings:changed', after)
    },
    ensureOnline: async () => connectivity.state === 'online' || (await connectivity.check()) === 'online'
  })

  const nativeAdapters: NativeAdapters = {
    openExternal: (url) => shell.openExternal(url),
    trashItem: (path) => shell.trashItem(path),
    showItemInFolder: (path) => shell.showItemInFolder(path),
    pickFolder: async (defaultPath) => {
      const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'], defaultPath }
      const r = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    pickFiles: async ({ multi, extensions, defaultPath, title }) => {
      const opts: Electron.OpenDialogOptions = {
        title,
        defaultPath,
        properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [{ name: 'Media', extensions }, { name: 'All files', extensions: ['*'] }]
      }
      const r = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? [] : r.filePaths
    }
  }

  // Loopback origin for the production renderer (D2); the dev server is used during development.
  let server: StaticServer | null = null
  let appOrigin: string
  if (isDev) {
    appOrigin = new URL(process.env['ELECTRON_RENDERER_URL']!).origin
  } else {
    server = await startStaticServer(rendererRoot(import.meta.dirname))
    appOrigin = server.origin
  }

  // media:// serves Library files and cached thumbnails by ID only (D4), and only to the app's own top frame:
  // requests from the YouTube iframe or any other origin are cancelled before they reach the handler.
  session.defaultSession.webRequest.onBeforeRequest({ urls: [`${MEDIA_SCHEME}://*/*`] }, (details, callback) => {
    const frame = details.frame
    const allowed = isAllowedMediaInitiator(
      { frameUrl: frame?.url ?? null, isTopFrame: frame ? !frame.parent : undefined, referrer: details.referrer, fromMainProcess: details.webContentsId === undefined && !frame },
      [appOrigin]
    )
    callback({ cancel: !allowed })
  })
  protocol.handle(MEDIA_SCHEME, (request) =>
    handleMediaRequest(request, { item: (id) => library.pathById(id), thumb: (id) => thumbnails.pathById(id) })
  )

  registerInvokeHandlers(
    ipcMain,
    createHandlers({
      platform: rendererPlatform(),
      metrics,
      native: nativeAdapters,
      settingsStore,
      settings,
      tools: toolsService,
      connectivity,
      search,
      links,
      jobs: jobService,
      library,
      libraryActions: new LibraryActions(library, nativeAdapters, () => events.emit('library:changed')),
      history,
      thumbnails,
      probe: (path) => probe(tools.ffprobe, path),
      events
    }),
    trustedOrigins(() => [appOrigin])
  )

  lockDownSessions(appOrigin)

  // Runner supervision (D1).
  const supervisor = new RunnerSupervisor({
    fork: () =>
      utilityProcess.fork(join(import.meta.dirname, 'job-runner.js'), [], { serviceName: 'media-shelf jobs', stdio: 'inherit' }) as unknown as ChildLike,
    onMessage: (msg) => {
      if (msg.t === 'network') {
        if (msg.ok) connectivity.reportSuccess()
        else connectivity.reportFailure()
      } else if (msg.t === 'stalled') {
        // Only a probe decides whether a stalled download means the app is offline.
        void connectivity.check()
      } else if (msg.t === 'log') {
        console[msg.level === 'info' ? 'log' : msg.level](`[job-runner] ${msg.message}`)
      } else {
        jobService.handleRunnerMessage(msg)
      }
    },
    onStart: (post) => jobService.attachRunner(post, { tools, platform, cacheDir: join(userData, 'yt-dlp-cache') }),
    onExit: () => jobService.detachRunner()
  })

  connectivity.onChange((state) => {
    events.emit('connectivity:changed', state)
    jobService.setConnectivity(state)
    if (state === 'online') {
      void settings.recheckApiKey()
      void toolsService.maybeDailyCheck()
    }
  })

  // OS network signals only trigger a probe (D8).
  let osOnline = net.isOnline()
  setInterval(() => {
    const now = net.isOnline()
    if (now !== osOnline) {
      osOnline = now
      connectivity.osSignal()
    }
  }, 3000).unref()
  powerMonitor.on('resume', () => connectivity.osSignal())

  // Window (D10, D11).
  const win = new BrowserWindow(windowOptions(platform, nativeTheme.shouldUseDarkColors, join(import.meta.dirname, '../preload/index.cjs')))
  mainWindow = win
  events.add(win.webContents)
  const quitGuard = new QuitGuard(
    () => jobService.list(),
    async ({ message, detail }) => {
      const r = await dialog.showMessageBox(win, { type: 'warning', message, detail, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 })
      return r.response === 0
    },
    () => app.quit()
  )
  win.on('close', (e) => quitGuard.intercept(e))
  app.on('before-quit', (e) => {
    quitGuard.intercept(e)
  })

  nativeTheme.on('updated', () => {
    const dark = nativeTheme.shouldUseDarkColors
    win.setBackgroundColor((dark ? THEME.dark : THEME.light).background)
    if (platform === 'win32') win.setTitleBarOverlay(titleBarOverlay(dark))
  })

  let deferredStarted = false
  const startDeferred = () => {
    if (deferredStarted) return
    deferredStarted = true
    // After first paint: runner, tool versions, update check, thumbnail cleanup (D10).
    void ensureYtDlp().then(() => {
      supervisor.start()
      void toolsService.refreshVersions().then(() => toolsService.maybeDailyCheck())
    })
    setInterval(() => void toolsService.maybeDailyCheck(), 60 * 60 * 1000).unref()
    if (settingsStore.get().apiKeyStatus === 'unchecked') void connectivity.whenInitialized(5000).then(() => settings.recheckApiKey())
    setTimeout(() => void thumbnails.prune().catch(() => undefined), 60_000).unref()
  }

  win.once('ready-to-show', () => {
    win.show()
    metrics.markWindowVisible()
    setTimeout(startDeferred, 0)
  })
  // Safety net: start background work even if ready-to-show never fires (e.g. a renderer error).
  setTimeout(startDeferred, 5000).unref()

  app.on('will-quit', () => {
    jobService.flush()
    supervisor.stop()
    connectivity.stop()
    void server?.close()
    try {
      db.close()
    } catch {
      // already closed
    }
  })

  void win.loadURL(isDev ? process.env['ELECTRON_RENDERER_URL']! : `${appOrigin}/`)
}

/** Navigation, popups and permissions: the renderer stays on the app origin; external links go to the browser. */
function lockDownSessions(appOrigin: string): void {
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      // Top-level navigation must stay on the app origin; subframes (the YouTube embed) are separate.
      let origin = ''
      try {
        origin = new URL(url).origin
      } catch {
        // invalid -> blocked
      }
      if (origin !== appOrigin) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
  // One policy for requests and checks (app/permissions.ts): clipboard-read only for the app's top frame.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(isPermissionAllowed(permission, { requestingUrl: details.requestingUrl, isMainFrame: details.isMainFrame }, appOrigin))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
    isPermissionAllowed(permission, { requestingUrl: details.requestingUrl ?? requestingOrigin, isMainFrame: details.isMainFrame }, appOrigin)
  )
}

app.on('window-all-closed', () => app.quit())
