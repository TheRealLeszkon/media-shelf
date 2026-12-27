import type { HistoryPayload, Platform, PlayRequest } from '@shared/types'
import { MEDIA_EXTENSIONS, type NativeAdapters } from '../app/native'
import { isAllowedExternalUrl } from '../app/open-external'
import type { StartupMetricsRecorder } from '../app/startup-metrics'
import { STARTUP_PROBE_TIMEOUT_MS, type ConnectivityMonitor } from '../connectivity/monitor'
import { appError } from '../errors'
import type { MediaInfo } from '../ffmpeg/ffmpeg'
import { probeFiles } from '../ffmpeg/probe-service'
import type { HistoryStore } from '../history/history-store'
import type { JobService } from '../jobs/job-service'
import type { LibraryActions } from '../library/library-actions'
import type { LibraryStore } from '../library/library-store'
import type { ThumbnailCache } from '../library/thumbnails'
import type { LinkService } from '../links/link-service'
import { parseLinks } from '../links/parse'
import type { SettingsService } from '../settings/settings-service'
import type { SettingsStore } from '../settings/settings-store'
import type { ToolsService } from '../tools/tools-service'
import type { SearchService } from '../youtube/search-client'
import type { EventSink, Handlers } from './register'

// One handler per InvokeContract channel. Renderer input is untrusted: every handler validates its args.

export interface HandlerContext {
  platform: Platform
  metrics: StartupMetricsRecorder
  native: NativeAdapters
  settingsStore: SettingsStore
  settings: SettingsService
  tools: ToolsService
  connectivity: ConnectivityMonitor
  search: SearchService
  links: LinkService
  jobs: JobService
  library: LibraryStore
  libraryActions: LibraryActions
  history: HistoryStore
  thumbnails: Pick<ThumbnailCache, 'cache'>
  probe: (path: string) => Promise<MediaInfo | null>
  events: EventSink
  /** How long connectivity:get waits for the startup probe (offline starting-section rule). */
  startupProbeWaitMs?: number
}

function validPlay(p: unknown): PlayRequest | null {
  const r = p as PlayRequest | null
  if (!r || typeof r !== 'object' || typeof r.title !== 'string') return null
  if (r.media === 'youtube' && typeof r.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(r.videoId)) {
    return { media: 'youtube', videoId: r.videoId, title: r.title.slice(0, 500), ...(typeof r.thumbnailUrl === 'string' ? { thumbnailUrl: r.thumbnailUrl } : {}) }
  }
  if (r.media === 'local' && typeof r.libraryItemId === 'string') return { media: 'local', libraryItemId: r.libraryItemId, title: r.title.slice(0, 500) }
  return null
}

export function createHandlers(ctx: HandlerContext): Handlers {
  const historyChanged = () => ctx.events.emit('history:changed')

  return {
    // ----- app -----
    'app:getPlatform': () => ctx.platform,
    'app:markInputReady': () => ctx.metrics.markInputReady(),
    'app:getStartupMetrics': () => ctx.metrics.latest(),
    'app:openExternal': async (url) => {
      if (!isAllowedExternalUrl(url)) return { ok: false, error: appError('unsupported_link', 'Only YouTube and Internet Archive links can be opened.') }
      try {
        await ctx.native.openExternal(url)
        return { ok: true, value: undefined }
      } catch {
        return { ok: false, error: appError('unknown') }
      }
    },

    // ----- settings -----
    'settings:get': () => ctx.settingsStore.get(),
    'settings:update': (patch) => {
      const s = ctx.settingsStore.update(patch)
      ctx.events.emit('settings:changed', s)
      return s
    },
    'settings:setApiKey': (key) => ctx.settings.setApiKey(key),
    'settings:clearApiKey': () => ctx.settings.clearApiKey(),
    'settings:chooseDownloadFolder': () => ctx.settings.chooseDownloadFolder(),

    // ----- tools -----
    'tools:getInfo': () => ctx.tools.info(),
    'tools:checkYtDlpUpdate': () => ctx.tools.checkYtDlpUpdate(),

    // ----- connectivity -----
    // Answers with the first settled state: waits for the (1.5 s) startup probe, with a small margin. The renderer
    // doesn't block on this; it renders the shell and switches Search -> Library if this settles offline.
    'connectivity:get': () => ctx.connectivity.whenInitialized(ctx.startupProbeWaitMs ?? STARTUP_PROBE_TIMEOUT_MS + 500),
    'connectivity:check': () => ctx.connectivity.check(),

    // ----- search (the only user of the YouTube Data API besides key validation) -----
    'search:query': async (query) => {
      const r = await ctx.search.search(query)
      if (r.ok && r.value.query && ctx.history.record({ type: 'search', query: r.value.query })) historyChanged()
      return r
    },

    // ----- links (Paste: never the YouTube API) -----
    'links:parse': (text) => parseLinks(typeof text === 'string' ? text.slice(0, 200_000) : ''),
    'links:playlistInfo': (link) => ctx.links.playlistInfo(link),
    'links:archiveInfo': (link, format) => ctx.links.archiveInfo(link, format),

    // ----- jobs -----
    'jobs:list': () => ctx.jobs.list(),
    'jobs:addDownloads': (requests) => ctx.jobs.addDownloads(requests),
    'jobs:addConversions': (requests) => ctx.jobs.addConversions(requests),
    'jobs:cancel': (id) => ctx.jobs.cancel(id),
    'jobs:retry': (id) => ctx.jobs.retry(id),
    'jobs:clearFinished': () => ctx.jobs.clearFinished(),

    // ----- conversion -----
    'convert:pickFiles': () => ctx.native.pickFiles({ multi: true, extensions: MEDIA_EXTENSIONS, title: 'Choose files to convert' }),
    'convert:probe': (paths) => probeFiles(paths, ctx.probe),

    // ----- library -----
    'library:query': (q) => ctx.library.query(q && typeof q === 'object' ? q : {}),
    'library:checkMissing': (ids) => ctx.libraryActions.checkMissing(ids),
    'library:locate': (id) => ctx.libraryActions.locate(String(id)),
    'library:remove': (id) => ctx.libraryActions.remove(id),
    'library:deleteFile': (id) => ctx.libraryActions.deleteFile(String(id)),
    'library:showInFolder': (id) => ctx.libraryActions.showInFolder(String(id)),

    // ----- history -----
    'history:query': (q) => ctx.history.query(q && typeof q === 'object' ? q : {}),
    'history:delete': (id) => {
      ctx.history.delete(id)
      historyChanged()
    },
    'history:clearAll': async () => {
      await ctx.history.clearAll() // chunked; yields to the event loop between chunks
      historyChanged()
    },
    'history:recordPlay': (raw) => {
      const play = validPlay(raw)
      if (!play) return
      let payload: HistoryPayload
      let thumbnailId: string | null = null
      if (play.media === 'youtube') {
        payload = { type: 'play', media: 'youtube', videoId: play.videoId, title: play.title, ...(play.thumbnailUrl ? { thumbnailUrl: play.thumbnailUrl } : {}) }
      } else {
        payload = { type: 'play', media: 'local', libraryItemId: play.libraryItemId, title: play.title }
        thumbnailId = ctx.library.get(play.libraryItemId)?.thumbnailId ?? null
      }
      const entry = ctx.history.record(payload, thumbnailId)
      if (!entry) return
      historyChanged()
      if (play.media === 'youtube' && play.thumbnailUrl) {
        // Cache the thumbnail so the entry renders offline later.
        void ctx.thumbnails.cache(play.thumbnailUrl).then((id) => {
          if (!id) return
          ctx.history.setThumbnail(entry.id, id)
          historyChanged()
        })
      }
    }
  }
}
