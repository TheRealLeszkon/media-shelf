// Persistent player (6.1, 6.2, 6.4): one host, large/mini by position only, lazy IFrame API,
// Error 153 attributes, mini controls, single active player, non-embeddable and lost-connection messages.
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, isShown, openSection, playerHost, renderApp, screen, waitFor, within } from '../test/utils'
import { FakeYTPlayer, installFakeYouTube } from '../mocks/fakeYouTube'
import { IFRAME_API_SRC } from './youtube'

async function playFirstResult() {
  const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
  fireEvent.change(box, { target: { value: 'lofi beats' } })
  fireEvent.submit(box.closest('form')!)
  const rows = await screen.findAllByTestId('search-result')
  fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Play / }))
  return rows
}

async function iframe(): Promise<HTMLIFrameElement> {
  return waitFor(() => {
    const el = playerHost().querySelector('iframe')
    expect(el).not.toBeNull()
    return el as HTMLIFrameElement
  })
}

describe('YouTube player loading', () => {
  it('does not load the IFrame API at startup, and loads it lazily on first YouTube play', async () => {
    await renderApp()
    expect(document.querySelector(`script[src="${IFRAME_API_SRC}"]`)).toBeNull()
    expect(playerHost().hidden).toBe(true)
    await playFirstResult()
    await waitFor(() => expect(document.querySelector(`script[src="${IFRAME_API_SRC}"]`)).not.toBeNull())
    // Simulate the API script finishing.
    installFakeYouTube()
    act(() => window.onYouTubeIframeAPIReady?.())
    const frame = await iframe()
    expect(frame.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin')
    const src = new URL(frame.src)
    expect(src.origin).toBe('https://www.youtube.com')
    expect(src.pathname).toBe('/embed/vid00000000')
    expect(src.searchParams.get('origin')).toBe(window.location.origin)
    expect(src.searchParams.get('enablejsapi')).toBe('1')
    expect(FakeYTPlayer.instances[0]!.opts.playerVars?.['origin']).toBe(window.location.origin)
  })

  it('shows a message if the YouTube player cannot load', async () => {
    await renderApp()
    await playFirstResult()
    const script = await waitFor(() => document.querySelector<HTMLScriptElement>(`script[src="${IFRAME_API_SRC}"]`)!)
    act(() => script.onerror?.(new Event('error')))
    expect(await within(playerHost()).findByText("The YouTube player couldn't load.")).toBeTruthy()
  })
})

describe('persistent player', () => {
  it('plays in the large player above the results and records the play', async () => {
    installFakeYouTube()
    const { mock } = await renderApp()
    await playFirstResult()
    await iframe()
    expect(playerHost().dataset['mode']).toBe('large')
    expect(screen.getAllByTestId('search-result')).toHaveLength(12)
    expect(document.querySelector('[data-section="search"] .player-anchor')).not.toBeNull()
    expect(mock.callsTo('history:recordPlay')[0]![0]).toMatchObject({ media: 'youtube', videoId: 'vid00000000' })
  })

  it('keeps the same iframe DOM node when switching sections (no reload), and expand returns without restarting', async () => {
    installFakeYouTube()
    await renderApp()
    await playFirstResult()
    const host = playerHost()
    const frame = await iframe()
    await waitFor(() => expect(within(host).getByRole('button', { name: 'Pause' })).toBeTruthy())

    await openSection('Activity', 'activity')
    expect(playerHost()).toBe(host)
    expect(host.querySelector('iframe')).toBe(frame)
    expect(host.dataset['mode']).toBe('mini')
    expect(host.getAttribute('aria-label')).toBe('Mini player')
    expect(within(host).getByText('lofi beats – result 1')).toBeTruthy()

    await openSection('Library', 'library')
    expect(host.querySelector('iframe')).toBe(frame)

    fireEvent.click(within(host).getByRole('button', { name: 'Expand player' }))
    await waitFor(() => expect(isShown('search')).toBe(true))
    expect(host.dataset['mode']).toBe('large')
    expect(host.querySelector('iframe')).toBe(frame)
    expect(FakeYTPlayer.instances).toHaveLength(1)
    const yt = FakeYTPlayer.instances[0]!
    expect(yt.calls.filter((c) => c.startsWith('load:'))).toEqual([])
    expect(yt.calls).not.toContain('stop')
  })

  it('mini player play/pause toggles playback', async () => {
    installFakeYouTube()
    await renderApp()
    await playFirstResult()
    await iframe()
    await openSection('Activity', 'activity')
    const host = playerHost()
    await waitFor(() => within(host).getByRole('button', { name: 'Pause' }))
    fireEvent.click(within(host).getByRole('button', { name: 'Pause' }))
    expect(FakeYTPlayer.instances[0]!.calls).toContain('pause')
    expect(within(host).getByRole('button', { name: 'Play' })).toBeTruthy()
  })

  it('closing the mini player stops playback and hides it', async () => {
    installFakeYouTube()
    await renderApp()
    await playFirstResult()
    await iframe()
    await openSection('Activity', 'activity')
    fireEvent.click(within(playerHost()).getByRole('button', { name: 'Close player' }))
    expect(playerHost().hidden).toBe(true)
    expect(FakeYTPlayer.instances[0]!.calls).toContain('stop')
  })

  it('Space toggles playback when no text field is focused, but not in the search box', async () => {
    installFakeYouTube()
    await renderApp()
    await playFirstResult()
    await iframe()
    const yt = await waitFor(() => {
      const p = FakeYTPlayer.instances[0]!
      expect(p.state).toBe(1)
      return p
    })
    const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
    box.focus()
    fireEvent.keyDown(box, { key: ' ', code: 'Space' })
    expect(yt.calls).not.toContain('pause')

    box.blur()
    const prevented = !fireEvent.keyDown(document.body, { key: ' ', code: 'Space' })
    expect(prevented).toBe(true)
    expect(yt.calls).toContain('pause')
  })

  it('a second YouTube play reuses the same iframe', async () => {
    installFakeYouTube()
    await renderApp()
    const rows = await playFirstResult()
    const frame = await iframe()
    await waitFor(() => expect(FakeYTPlayer.instances[0]!.state).toBe(1))
    fireEvent.click(within(rows[1]!).getByRole('button', { name: /^Play / }))
    await waitFor(() => expect(FakeYTPlayer.instances[0]!.calls).toContain('load:vid00000001'))
    expect(playerHost().querySelector('iframe')).toBe(frame)
    expect(within(playerHost()).getByText('lofi beats – result 2')).toBeTruthy()
  })
})

describe('single active player', () => {
  it('playing a Library file stops the YouTube video and plays the file', async () => {
    installFakeYouTube()
    await renderApp({ library: 5 })
    await playFirstResult()
    await iframe()
    await waitFor(() => expect(FakeYTPlayer.instances[0]!.state).toBe(1))
    const lib = await openSection('Library', 'library')
    const rows = await lib.findAllByTestId('library-row')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Play / }))
    const host = playerHost()
    await waitFor(() => expect(host.dataset['media']).toBe('local'))
    expect(FakeYTPlayer.instances[0]!.calls).toContain('stop')
    const video = host.querySelector('video')!
    expect(video.getAttribute('src')).toBe('media://item/lib-0')
    expect(video.hidden).toBe(false)
    expect((host.querySelector('.player__yt') as HTMLElement).hidden).toBe(true)
    expect(host.dataset['mode']).toBe('large')

    // And back: a YouTube play stops the local file.
    await openSection('Search', 'search')
    fireEvent.click(within(screen.getAllByTestId('search-result')[1]!).getByRole('button', { name: /^Play / }))
    await waitFor(() => expect(host.dataset['media']).toBe('youtube'))
    expect(video.hasAttribute('src')).toBe(false)
  })
})

describe('YouTube problems', () => {
  it('shows "can\'t be played here" with Open in browser for non-embeddable videos', async () => {
    installFakeYouTube()
    const { mock } = await renderApp()
    await playFirstResult()
    await iframe()
    act(() => FakeYTPlayer.instances[0]!.fail(150))
    const host = playerHost()
    expect(within(host).getByText("This video can't be played in the app.")).toBeTruthy()
    fireEvent.click(within(host).getByRole('button', { name: 'Open in browser' }))
    await waitFor(() => expect(mock.callsTo('app:openExternal')).toEqual([['https://www.youtube.com/watch?v=vid00000000']]))
  })

  it('reports error 153 as an app-verification problem (not "not embeddable"), logs it, and offers Open in browser', async () => {
    installFakeYouTube()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { mock } = await renderApp()
      await playFirstResult()
      await iframe()
      act(() => FakeYTPlayer.instances[0]!.fail(153))
      const host = playerHost()
      expect(within(host).getByText("YouTube couldn't verify this app (error 153). Open in browser instead?")).toBeTruthy()
      expect(within(host).queryByText("This video can't be played in the app.")).toBeNull()
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('error 153'))
      fireEvent.click(within(host).getByRole('button', { name: 'Open in browser' }))
      await waitFor(() => expect(mock.callsTo('app:openExternal')).toEqual([['https://www.youtube.com/watch?v=vid00000000']]))
    } finally {
      logged.mockRestore()
    }
  })

  it('shows the lost-connection message when the network drops mid-video, and resumes when back', async () => {
    installFakeYouTube()
    const { mock } = await renderApp()
    await playFirstResult()
    await iframe()
    const yt = FakeYTPlayer.instances[0]!
    await waitFor(() => expect(yt.state).toBe(1))
    act(() => mock.setConnectivity('offline'))
    const host = playerHost()
    expect(within(host).getByText('Connection lost.')).toBeTruthy()
    expect(within(host).getByText('Playback will resume when the app is back online.')).toBeTruthy()
    const playsBefore = yt.calls.filter((c) => c === 'play').length
    act(() => mock.setConnectivity('online'))
    expect(within(host).queryByText('Connection lost.')).toBeNull()
    expect(yt.calls.filter((c) => c === 'play').length).toBe(playsBefore + 1)
  })
})
