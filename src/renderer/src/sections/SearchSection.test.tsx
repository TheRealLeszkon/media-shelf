// Search section (5.2) and Download on results (8.8): every scenario in specs/youtube-search.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, isShown, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

async function searchFor(q: string) {
  const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
  fireEvent.change(box, { target: { value: q } })
  fireEvent.submit(box.closest('form')!)
}

describe('Search', () => {
  it('lists results with thumbnail, title, channel and duration', async () => {
    const { mock } = await renderApp()
    await searchFor('lofi beats')
    const rows = await screen.findAllByTestId('search-result')
    expect(rows).toHaveLength(12)
    const first = within(rows[0]!)
    expect(first.getByText('lofi beats – result 1')).toBeTruthy()
    expect(first.getByText('Channel 1')).toBeTruthy()
    expect(rows[0]!.textContent).toContain('1:00')
    expect(rows[0]!.querySelector('img')!.getAttribute('src')).toBe('https://i.ytimg.com/vi/vid0/mqdefault.jpg')
    expect(mock.callsTo('search:query')).toEqual([['lofi beats']])
  })

  it('shows results within 150 ms of the API response', async () => {
    const mock = createMockApi()
    await renderApp(mock)
    const release = mock.hold('search:query')
    await searchFor('lofi beats')
    expect(await screen.findByText('Searching…')).toBeTruthy()
    const t0 = performance.now()
    release()
    await screen.findAllByTestId('search-result', undefined, { interval: 5 })
    expect(performance.now() - t0).toBeLessThan(150)
  })

  it('shows "No results for" and the query instead of an empty list', async () => {
    await renderApp({ search: 'empty' })
    await searchFor('zzqx')
    expect(await screen.findByText('No results for “zzqx”')).toBeTruthy()
    expect(screen.queryAllByTestId('search-result')).toHaveLength(0)
  })

  it('explains a missing API key on open, with key instructions and a link to Settings', async () => {
    await renderApp({ settings: { apiKeyStatus: 'missing' } })
    const msg = screen.getByTestId('search-no-key')
    expect(within(msg).getByText('A YouTube API key is needed to search.')).toBeTruthy()
    expect(within(msg).getByRole('list', { name: 'How to get a YouTube API key' })).toBeTruthy()
    fireEvent.click(within(msg).getByRole('button', { name: 'Open Settings' }))
    await waitFor(() => expect(isShown('settings')).toBe(true))
  })

  it('shows the no-key message when a search reports no_api_key', async () => {
    await renderApp({ search: 'no_api_key' })
    await searchFor('x')
    expect(await screen.findByTestId('search-no-key')).toBeTruthy()
  })

  it('shows the daily-limit message mentioning midnight Pacific time; Paste and Library remain usable', async () => {
    await renderApp({ search: 'quota_exceeded' })
    await searchFor('lofi')
    const msg = await screen.findByTestId('search-quota')
    expect(msg.textContent).toContain("You've reached today's YouTube search limit.")
    expect(msg.textContent).toContain('resets at midnight Pacific time')
    expect(msg.textContent).toContain('Paste and Library still work')
    fireEvent.click(within(msg).getByRole('button', { name: 'Open Paste' }))
    await waitFor(() => expect(isShown('paste')).toBe(true))
    await openSection('Search', 'search')
    fireEvent.click(within(screen.getByTestId('search-quota')).getByRole('button', { name: 'Open Library' }))
    await waitFor(() => expect(isShown('library')).toBe(true))
  })

  it('shows an invalid-key message with a link to Settings when YouTube rejects the key', async () => {
    await renderApp({ search: 'invalid_api_key' })
    await searchFor('lofi')
    const msg = await screen.findByTestId('search-invalid-key')
    expect(msg.textContent).toContain('Your YouTube API key is invalid or no longer allowed.')
    fireEvent.click(within(msg).getByRole('button', { name: 'Open Settings' }))
    await waitFor(() => expect(isShown('settings')).toBe(true))
  })

  it('shows the offline message with Try again and Open Library', async () => {
    const { mock } = await renderApp()
    act(() => mock.setConnectivity('offline'))
    const msg = screen.getByTestId('search-offline')
    expect(msg.textContent).toContain('Search needs an internet connection.')
    expect(msg.textContent).toContain('Library, History and Convert work offline.')
    fireEvent.click(within(msg).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(mock.callsTo('connectivity:check')).toHaveLength(1))
    expect(screen.getByTestId('search-offline')).toBeTruthy()
    fireEvent.click(within(msg).getByRole('button', { name: 'Open Library' }))
    await waitFor(() => expect(isShown('library')).toBe(true))
  })

  it('Try again re-runs the search once the connection is back', async () => {
    const { mock } = await renderApp({ search: 'offline' })
    await searchFor('lofi')
    const msg = await screen.findByTestId('search-offline')
    mock.searchMode = 'results'
    mock.checkResult = 'online'
    fireEvent.click(within(msg).getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByTestId('search-result')).toHaveLength(12)
  })

  it('shows a distinct message for unknown errors with Try again', async () => {
    const { mock } = await renderApp({ search: 'unknown' })
    await searchFor('lofi')
    const msg = await screen.findByTestId('search-error')
    expect(msg.textContent).toContain("Search didn't work.")
    mock.searchMode = 'results'
    fireEvent.click(within(msg).getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByTestId('search-result')).toHaveLength(12)
  })

  it('reports a failed IPC call as an error, not a crash', async () => {
    const { mock } = await renderApp()
    mock.failNext('search:query', 'boom')
    await searchFor('lofi')
    expect((await screen.findByTestId('search-error')).textContent).toContain('boom')
  })

  it('offline, quota and invalid-key messages are all different', async () => {
    const texts = new Set<string>()
    for (const mode of ['offline', 'quota_exceeded', 'invalid_api_key'] as const) {
      await renderApp({ search: mode })
      await searchFor('q')
      const msg = await screen.findByTestId(mode === 'offline' ? 'search-offline' : mode === 'quota_exceeded' ? 'search-quota' : 'search-invalid-key')
      texts.add(msg.textContent ?? '')
      const { cleanup } = await import('@testing-library/react')
      cleanup()
    }
    expect(texts.size).toBe(3)
  })
})

describe('Download from results', () => {
  it('queues the result in the default format, marks the button, and the job appears in Activity', async () => {
    const { mock } = await renderApp({ settings: { defaultFormat: 'mp4' } })
    await searchFor('lofi beats')
    const rows = await screen.findAllByTestId('search-result')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Download/ }))
    expect(await within(rows[0]!).findByText('Queued')).toBeTruthy()
    const [requests] = mock.callsTo('jobs:addDownloads')[0]!
    expect(requests).toHaveLength(1)
    expect(requests[0]!.format).toBe('mp4')
    expect(requests[0]!.link.videoId).toBe('vid00000000')
    expect(requests[0]!.titleHint).toBe('lofi beats – result 1')
    expect(mock.callsTo('search:query')).toHaveLength(1)

    const activity = await openSection('Activity', 'activity')
    const job = await activity.findByTestId('job-row')
    expect(job.textContent).toContain('lofi beats – result 1')
    expect(job.textContent).toContain('MP4')
  })

  it('says "Already queued" when the same video and format is already in the queue', async () => {
    const { mock } = await renderApp()
    await searchFor('lofi beats')
    const rows = await screen.findAllByTestId('search-result')
    // Queue it once through the API directly, then click.
    await mock.api.invoke('jobs:addDownloads', [
      { link: { input: 'x', kind: 'youtube_video', url: 'https://www.youtube.com/watch?v=vid00000000', videoId: 'vid00000000' }, format: 'mp3' }
    ])
    fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Download/ }))
    expect(await within(rows[0]!).findByText('Already queued')).toBeTruthy()
  })
})
