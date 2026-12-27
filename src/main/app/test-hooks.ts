// TEST-ONLY overrides used by the Playwright e2e suite (e2e/). Every hook is inert unless its environment
// variable is set, and they are read only in the main process (never exposed to the renderer):
//
//   MEDIA_SHELF_TEST_USER_DATA    isolated userData directory (database, settings, yt-dlp copy, thumbnails)
//   MEDIA_SHELF_TEST_PROBE_URL    connectivity probe URL (loopback only), so tests decide online/offline
//   MEDIA_SHELF_TEST_YOUTUBE_API  YouTube Data API base URL (loopback only), served by a fixture server
//   MEDIA_SHELF_TEST_PROXY        proxy for every other request of the default session (e.g. 127.0.0.1:9 to
//                                 block outbound networking); loopback requests bypass it

export interface TestHooks {
  userDataDir: string | null
  probeUrl: string | null
  youtubeApiBase: string | null
  proxy: string | null
}

/** Accepts only http(s) URLs on 127.0.0.1 / localhost so the hooks can never redirect real traffic elsewhere. */
function loopbackUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const u = new URL(value)
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return value.replace(/\/+$/, '')
  } catch {
    // ignored: invalid URL means no override
  }
  return null
}

export function readTestHooks(env: Record<string, string | undefined>): TestHooks {
  return {
    userDataDir: env['MEDIA_SHELF_TEST_USER_DATA'] || null,
    probeUrl: loopbackUrl(env['MEDIA_SHELF_TEST_PROBE_URL']),
    youtubeApiBase: loopbackUrl(env['MEDIA_SHELF_TEST_YOUTUBE_API']),
    proxy: env['MEDIA_SHELF_TEST_PROXY'] || null
  }
}
