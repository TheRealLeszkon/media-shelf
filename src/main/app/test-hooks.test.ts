import { describe, expect, it } from 'vitest'
import { readTestHooks } from './test-hooks'

describe('readTestHooks', () => {
  it('is inert without the env vars', () => {
    expect(readTestHooks({})).toEqual({ userDataDir: null, probeUrl: null, youtubeApiBase: null, proxy: null })
  })

  it('reads every override', () => {
    expect(
      readTestHooks({
        MEDIA_SHELF_TEST_USER_DATA: '/tmp/ud',
        MEDIA_SHELF_TEST_PROBE_URL: 'http://127.0.0.1:5000/generate_204',
        MEDIA_SHELF_TEST_YOUTUBE_API: 'http://localhost:5000/youtube/v3/',
        MEDIA_SHELF_TEST_PROXY: '127.0.0.1:9'
      })
    ).toEqual({
      userDataDir: '/tmp/ud',
      probeUrl: 'http://127.0.0.1:5000/generate_204',
      youtubeApiBase: 'http://localhost:5000/youtube/v3',
      proxy: '127.0.0.1:9'
    })
  })

  it('refuses non-loopback URLs', () => {
    const h = readTestHooks({ MEDIA_SHELF_TEST_PROBE_URL: 'https://example.com/204', MEDIA_SHELF_TEST_YOUTUBE_API: 'not a url' })
    expect(h.probeUrl).toBeNull()
    expect(h.youtubeApiBase).toBeNull()
  })
})

describe('hook targets', () => {
  it('httpProbe uses the overridden probe URL', async () => {
    const { httpProbe } = await import('../connectivity/monitor')
    const urls: string[] = []
    const probe = httpProbe(async (url) => (urls.push(url), new Response(null, { status: 204 })), 1000, 'http://127.0.0.1:1/generate_204')
    expect(await probe()).toBe(true)
    expect(urls).toEqual(['http://127.0.0.1:1/generate_204'])
  })

  it('YouTubeClient uses the overridden API base', async () => {
    const { YouTubeClient } = await import('../youtube/search-client')
    const urls: string[] = []
    const client = new YouTubeClient(async (url) => (urls.push(url), new Response('{"items":[]}', { status: 200 })), 'http://127.0.0.1:1/youtube/v3')
    await client.search('q', 'k')
    expect(urls[0]).toMatch(/^http:\/\/127\.0\.0\.1:1\/youtube\/v3\/search\?/)
  })
})
