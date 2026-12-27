// Library (10.1–10.3): listing, empty state, search/filter/sort, virtualization at 10,000 items,
// file actions with confirmation, Missing rows checked only on screen, Locate… and Remove.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'
import { makeLibraryItems } from '../mocks/fixtures'

async function openLibrary(opts: Parameters<typeof renderApp>[0] = {}) {
  const r = await renderApp(opts)
  const view = await openSection('Library', 'library')
  return { ...r, view }
}

describe('Library', () => {
  it('lists files with thumbnail, title, format, size, date and source', async () => {
    const now = Date.now()
    const items = makeLibraryItems(3, now)
    items[0]!.source = 'youtube'
    items[1]!.source = 'archive'
    items[2]!.source = 'local'
    const { view } = await openLibrary({ library: items })
    const rows = await view.findAllByTestId('library-row')
    expect(rows).toHaveLength(3)
    const r0 = rows[0]!
    expect(r0.textContent).toContain(items[0]!.title)
    expect(r0.textContent).toContain('MP4')
    expect(r0.textContent).toMatch(/MB/)
    expect(r0.textContent).toContain('YouTube')
    expect(r0.querySelector('img')).toBeNull() // no cached thumbnail: placeholder icon
    expect(rows[1]!.querySelector('img')!.getAttribute('src')).toBe('media://thumb/thumb-1')
    expect(rows[1]!.textContent).toContain('Internet Archive')
    expect(rows[2]!.textContent).toContain('Local file')
  })

  it('shows an empty state with links to Search and Paste', async () => {
    const { view } = await openLibrary({ library: 0 })
    const empty = await view.findByTestId('library-empty')
    expect(empty.textContent).toContain('Files you download or convert will appear here.')
    fireEvent.click(within(empty).getByRole('button', { name: 'Go to Paste' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Paste links' })).toBeTruthy())
  })

  it('filters to audio files matching "beats"', async () => {
    const { mock, view } = await openLibrary({ library: 300 })
    await view.findAllByTestId('library-row')
    fireEvent.click(view.getByRole('radio', { name: 'Audio' }))
    fireEvent.change(view.getByRole('searchbox', { name: 'Search Library' }), { target: { value: 'beats' } })
    await waitFor(() => expect(mock.callsTo('library:query').at(-1)![0]).toMatchObject({ text: 'beats', kind: 'audio' }))
    await waitFor(() => {
      const rows = view.getAllByTestId('library-row')
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        const item = mock.library.find((i) => i.id === row.dataset['id'])!
        expect(item.kind).toBe('audio')
        expect(item.title.toLowerCase()).toContain('beats')
      }
    })
  })

  it('sorts by title, and says when nothing matches', async () => {
    const { mock, view } = await openLibrary({ library: 50 })
    await view.findAllByTestId('library-row')
    fireEvent.change(view.getByRole('combobox', { name: 'Sort' }), { target: { value: 'title_asc' } })
    await waitFor(() => expect(mock.callsTo('library:query').at(-1)![0].sort).toBe('title_asc'))
    fireEvent.change(view.getByRole('searchbox', { name: 'Search Library' }), { target: { value: 'nothing-like-this' } })
    expect(await view.findByTestId('library-no-match')).toBeTruthy()
  })

  it('virtualizes 10,000 items: only visible rows render and only visible pages are fetched', async () => {
    const { mock, view } = await openLibrary({ library: 10_000 })
    const rows = await view.findAllByTestId('library-row')
    expect(rows.length).toBeLessThan(40)
    expect(document.querySelector('.library-list [role="list"]')!.getAttribute('style')).toContain(`height: ${10_000 * 64}px`)
    expect(mock.callsTo('library:query').every(([q]) => (q.limit ?? 0) <= 100)).toBe(true)

    const scroller = document.querySelector<HTMLElement>('.library-list')!
    act(() => {
      scroller.scrollTop = 5000 * 64
      fireEvent.scroll(scroller)
    })
    await waitFor(() => expect(view.getAllByTestId('library-row').some((r) => r.dataset['id'] === 'lib-5000')).toBe(true))
    expect(view.getAllByTestId('library-row').length).toBeLessThan(40)
    expect(mock.callsTo('library:query').length).toBeLessThan(6)
  })

  it('checks missing files only for rows on screen and shows Missing with Locate… and Remove from library', async () => {
    const mock = createMockApi({ library: 10_000 })
    mock.missingIds.add('lib-1')
    const { view } = await openLibrary(mock)
    const row = await waitFor(() => {
      const r = view.getAllByTestId('library-row').find((x) => x.dataset['id'] === 'lib-1')!
      expect(r.textContent).toContain('Missing')
      return r
    })
    expect(within(row).getByRole('button', { name: 'Locate…' })).toBeTruthy()
    expect(within(row).getByRole('button', { name: 'Remove from library' })).toBeTruthy()
    expect(within(row).queryByRole('button', { name: /^Play / })).toBeNull()
    const checked = mock.callsTo('library:checkMissing').flatMap(([ids]) => ids)
    expect(checked.length).toBeGreaterThan(0)
    expect(checked.length).toBeLessThan(40)
  })

  it('Locate… clears Missing and the file plays from the new location', async () => {
    const mock = createMockApi({ library: 5 })
    mock.missingIds.add('lib-0')
    const { view } = await openLibrary(mock)
    const row = await waitFor(() => {
      const r = view.getAllByTestId('library-row')[0]!
      expect(r.textContent).toContain('Missing')
      return r
    })
    fireEvent.click(within(row).getByRole('button', { name: 'Locate…' }))
    await waitFor(() => expect(view.getAllByTestId('library-row')[0]!.textContent).not.toContain('Missing'))
    fireEvent.click(within(view.getAllByTestId('library-row')[0]!).getByRole('button', { name: /^Play / }))
    await waitFor(() => expect(screen.getByTestId('player-host').querySelector('video')!.getAttribute('src')).toBe('media://item/lib-0'))
  })

  it('Remove from library removes only the entry', async () => {
    const mock = createMockApi({ library: 3 })
    mock.missingIds.add('lib-0')
    const { view } = await openLibrary(mock)
    const row = await waitFor(() => {
      const r = view.getAllByTestId('library-row')[0]!
      expect(r.textContent).toContain('Missing')
      return r
    })
    fireEvent.click(within(row).getByRole('button', { name: 'Remove from library' }))
    await waitFor(() => expect(view.getAllByTestId('library-row')).toHaveLength(2))
    expect(mock.callsTo('library:remove')).toEqual([['lib-0']])
    expect(mock.callsTo('library:deleteFile')).toHaveLength(0)
  })

  it('Delete file asks for confirmation, then moves the file to the Trash and removes the entry', async () => {
    const { mock, view } = await openLibrary({ library: 3, platform: 'darwin' })
    const rows = await view.findAllByTestId('library-row')
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Delete file' }))
    let dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('moved to the Trash')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mock.callsTo('library:deleteFile')).toHaveLength(0)

    fireEvent.click(within(view.getAllByTestId('library-row')[0]!).getByRole('button', { name: 'Delete file' }))
    dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete file' }))
    await waitFor(() => expect(view.getAllByTestId('library-row')).toHaveLength(2))
    expect(mock.callsTo('library:deleteFile')).toEqual([['lib-0']])
    expect(view.getByText(/Moved “.*” to the Trash\./)).toBeTruthy()
  })

  it('uses Show in Explorer and Recycle Bin wording on Windows', async () => {
    const { mock, view } = await openLibrary({ library: 1, platform: 'win32' })
    const row = (await view.findAllByTestId('library-row'))[0]!
    fireEvent.click(within(row).getByRole('button', { name: 'Show in Explorer' }))
    await waitFor(() => expect(mock.callsTo('library:showInFolder')).toEqual([['lib-0']]))
    fireEvent.click(within(row).getByRole('button', { name: 'Delete file' }))
    expect(screen.getByRole('dialog').textContent).toContain('Recycle Bin')
  })

  it('Show in Finder on macOS', async () => {
    const { view } = await openLibrary({ library: 1, platform: 'darwin' })
    const row = (await view.findAllByTestId('library-row'))[0]!
    expect(within(row).getByRole('button', { name: 'Show in Finder' })).toBeTruthy()
  })

  it('plays a file in the large player at the top of the Library', async () => {
    const { mock, view } = await openLibrary({ library: 2 })
    const row = (await view.findAllByTestId('library-row'))[1]!
    fireEvent.click(within(row).getByRole('button', { name: /^Play / }))
    const host = screen.getByTestId('player-host')
    await waitFor(() => expect(host.dataset['mode']).toBe('large'))
    expect(host.querySelector('video')!.getAttribute('src')).toBe('media://item/lib-1')
    expect(mock.callsTo('history:recordPlay')[0]![0]).toEqual({ media: 'local', libraryItemId: 'lib-1', title: mock.library[1]!.title })
  })

  it('works offline: entries display with thumbnails and play', async () => {
    await renderApp({ connectivity: 'offline', library: 3 })
    const lib = within(document.querySelector<HTMLElement>('[data-section="library"]')!)
    const rows = await lib.findAllByTestId('library-row')
    expect(rows[1]!.querySelector('img')!.getAttribute('src')).toBe('media://thumb/thumb-1')
    fireEvent.click(within(rows[1]!).getByRole('button', { name: /^Play / }))
    await waitFor(() => expect(screen.getByTestId('player-host').dataset['media']).toBe('local'))
  })

  it('refreshes when a download completes (library:changed)', async () => {
    const { mock, view } = await openLibrary({ library: 1 })
    await view.findAllByTestId('library-row')
    act(() => {
      mock.library = [...makeLibraryItems(2)]
      mock.emit('library:changed', undefined)
    })
    await waitFor(() => expect(view.getAllByTestId('library-row')).toHaveLength(2))
  })

  it('shows loading, then an error with Try again', async () => {
    const mock = createMockApi({ library: 2 })
    await renderApp(mock)
    const release = mock.hold('library:query')
    const view = await openSection('Library', 'library')
    expect(view.getByText('Loading Library…')).toBeTruthy()
    mock.failNext('library:query', 'db locked')
    act(() => release())
    expect(await view.findByText("Couldn't load the Library.")).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    expect(await view.findAllByTestId('library-row')).toHaveLength(2)
  })
})
