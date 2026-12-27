// History (11.2): scenarios in specs/activity-history plus History/Library independence.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import type { HistoryEntry } from '@shared/types'
import { fireEvent, isShown, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

const DAY = 86_400_000

function entries(now = Date.now()): HistoryEntry[] {
  return [
    { id: 'e1', createdAt: now - 1000, thumbnailId: null, payload: { type: 'search', query: 'lofi beats' } },
    { id: 'e2', createdAt: now - 2000, thumbnailId: 'thumb-e2', payload: { type: 'download', title: 'Song A', format: 'mp3', libraryItemId: 'lib-0' } },
    { id: 'e3', createdAt: now - DAY, thumbnailId: 'thumb-e3', payload: { type: 'play', media: 'youtube', videoId: 'abcdefghijk', title: 'Night drive' } },
    {
      id: 'e4',
      createdAt: now - DAY - 1000,
      thumbnailId: null,
      payload: {
        type: 'failure',
        title: 'Private one',
        jobKind: 'download',
        error: { code: 'video_unavailable', message: "This video isn't available for download" },
        retry: { download: { link: { input: 'https://youtu.be/zzzzzzzzzzz', kind: 'youtube_video', url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz', videoId: 'zzzzzzzzzzz' }, format: 'mp4' } }
      }
    },
    { id: 'e5', createdAt: now - 5 * DAY, thumbnailId: null, payload: { type: 'conversion', title: 'trip.mov', preset: 'mp4_compatible', libraryItemId: 'lib-1' } }
  ]
}

async function openHistory(opts: Parameters<typeof renderApp>[0] = {}) {
  const r = await renderApp(opts)
  const view = await openSection('History', 'history')
  return { ...r, view }
}

describe('History', () => {
  it('shows entries newest first, grouped by day (Today, Yesterday, then dates)', async () => {
    const { view } = await openHistory({ history: entries() })
    const rows = await view.findAllByTestId('history-row')
    expect(rows.map((r) => r.dataset['type'])).toEqual(['search', 'download', 'play', 'failure', 'conversion'])
    const labels = view.getAllByTestId('day-label').map((l) => l.textContent)
    expect(labels[0]).toBe('Today')
    expect(labels[1]).toBe('Yesterday')
    expect(labels).toHaveLength(3)
    expect(rows[1]!.textContent).toContain('Downloaded Song A (MP3)')
    expect(rows[4]!.textContent).toContain('Converted trip.mov (MP4 compatible)')
  })

  it('Failed filter lists only failed entries, grouped by day', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    await view.findAllByTestId('history-row')
    fireEvent.change(view.getByRole('combobox', { name: 'Type' }), { target: { value: 'failure' } })
    await waitFor(() => expect(view.getAllByTestId('history-row').map((r) => r.dataset['type'])).toEqual(['failure']))
    expect(mock.callsTo('history:query').at(-1)![0].type).toBe('failure')
    expect(view.getAllByTestId('day-label').map((l) => l.textContent)).toEqual(['Yesterday'])
  })

  it('searches History text', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    await view.findAllByTestId('history-row')
    fireEvent.change(view.getByRole('searchbox', { name: 'Search History' }), { target: { value: 'night' } })
    await waitFor(() => expect(view.getAllByTestId('history-row')).toHaveLength(1))
    expect(mock.callsTo('history:query').at(-1)![0].text).toBe('night')
  })

  it('clicking a "searched lofi beats" entry opens Search with results for "lofi beats"', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    fireEvent.click(await view.findByRole('button', { name: 'Searched “lofi beats”' }))
    await waitFor(() => expect(isShown('search')).toBe(true))
    expect((screen.getByRole('searchbox', { name: 'Search YouTube' }) as HTMLInputElement).value).toBe('lofi beats')
    expect(await screen.findAllByTestId('search-result')).toHaveLength(12)
    expect(mock.callsTo('search:query')).toEqual([['lofi beats']])
  })

  it('clicking a play entry plays it again', async () => {
    const { view } = await openHistory({ history: entries() })
    fireEvent.click(await view.findByRole('button', { name: 'Played Night drive' }))
    const host = screen.getByTestId('player-host')
    await waitFor(() => expect(host.hidden).toBe(false))
    expect(host.dataset['media']).toBe('youtube')
    expect(within(host).getByText('Night drive')).toBeTruthy()
  })

  it('Retry on a failed download queues it again with the same link and format', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    fireEvent.click(await view.findByRole('button', { name: 'Retry Private one' }))
    await waitFor(() => expect(mock.callsTo('jobs:addDownloads')).toHaveLength(1))
    const [req] = mock.callsTo('jobs:addDownloads')[0]![0]
    expect(req!.link.url).toBe('https://www.youtube.com/watch?v=zzzzzzzzzzz')
    expect(req!.format).toBe('mp4')
    expect(await view.findByText('Queued “Private one” again.')).toBeTruthy()
  })

  it('deletes a single entry', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    fireEvent.click(await view.findByRole('button', { name: 'Delete entry: Downloaded Song A (MP3)' }))
    await waitFor(() => expect(view.getAllByTestId('history-row')).toHaveLength(4))
    expect(mock.callsTo('history:delete')).toEqual([['e2']])
  })

  it('Clear all asks for confirmation, empties History, and leaves Library untouched', async () => {
    const { mock, view } = await openHistory({ history: entries(), library: 5 })
    await view.findAllByTestId('history-row')
    fireEvent.click(view.getByRole('button', { name: 'Clear all' }))
    const dialog = screen.getByRole('dialog', { name: 'Clear all history?' })
    expect(dialog.textContent).toContain('Files in your Library are not affected.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear all' }))
    expect(await view.findByTestId('history-empty')).toBeTruthy()
    expect(mock.history).toHaveLength(0)
    expect(mock.library).toHaveLength(5)
    expect(mock.callsTo('library:remove')).toHaveLength(0)
    expect(mock.callsTo('library:deleteFile')).toHaveLength(0)
    const lib = await openSection('Library', 'library')
    expect(await lib.findAllByTestId('library-row')).toHaveLength(5)
  })

  it('pausing shows the "History paused" notice; resume removes it', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    await view.findAllByTestId('history-row')
    fireEvent.click(view.getByRole('button', { name: 'Pause history' }))
    expect((await view.findByTestId('history-paused')).textContent).toContain('History paused.')
    expect(mock.settings.historyPaused).toBe(true)
    // A play while paused is reported, and main (here the mock) records nothing.
    const before = mock.history.length
    await mock.api.invoke('history:recordPlay', { media: 'youtube', videoId: 'x', title: 'x' })
    expect(mock.history).toHaveLength(before)
    fireEvent.click(within(view.getByTestId('history-paused')).getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(view.queryByTestId('history-paused')).toBeNull())
  })

  it('reflects a pause set elsewhere (settings:changed)', async () => {
    const { mock, view } = await openHistory({ history: entries() })
    await view.findAllByTestId('history-row')
    act(() => mock.emit('settings:changed', { ...mock.settings, historyPaused: true }))
    expect(view.getByTestId('history-paused')).toBeTruthy()
  })

  it('virtualizes 10,000 entries', async () => {
    const { view } = await openHistory({ history: 10_000 })
    const rows = await view.findAllByTestId('history-row')
    expect(rows.length).toBeLessThan(40)
    expect(document.querySelector('.history-list [role="list"]')!.getAttribute('style')).toContain(`height: ${10_000 * 56}px`)
    const scroller = document.querySelector<HTMLElement>('.history-list')!
    act(() => {
      scroller.scrollTop = 9000 * 56
      fireEvent.scroll(scroller)
    })
    await waitFor(() => expect(view.getAllByTestId('history-row').length).toBeGreaterThan(0))
    expect(document.querySelector('.history-list [data-index="9000"]')).not.toBeNull()
  })

  it('shows thumbnails from the local cache (works offline)', async () => {
    const { view } = await openHistory({ history: entries(), connectivity: 'offline' })
    const rows = await view.findAllByTestId('history-row')
    expect(rows[1]!.querySelector('img')!.getAttribute('src')).toBe('media://thumb/thumb-e2')
  })

  it('shows empty, loading and error states', async () => {
    const mock = createMockApi()
    await renderApp(mock)
    const release = mock.hold('history:query')
    const view = await openSection('History', 'history')
    expect(view.getByText('Loading History…')).toBeTruthy()
    mock.failNext('history:query', 'db locked')
    act(() => release())
    expect(await view.findByText("Couldn't load History.")).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    expect(await view.findByTestId('history-empty')).toBeTruthy()
  })
})
