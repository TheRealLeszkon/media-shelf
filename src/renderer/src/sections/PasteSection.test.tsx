// Paste tab (8.7): every renderer-visible scenario in specs/media-downloads, plus offline queuing
// (specs/connectivity, specs/job-queue) and the remembered format (specs/app-settings).
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

const YT = (id: string) => `https://www.youtube.com/watch?v=${id}`

async function openPaste(opts: Parameters<typeof renderApp>[0] = {}) {
  const r = await renderApp(opts)
  const view = await openSection('Paste', 'paste')
  const input = view.getByLabelText(/one per line/) as HTMLTextAreaElement
  return { ...r, view, input }
}

function addLinks(input: HTMLTextAreaElement, text: string) {
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Add to queue' }))
}

describe('Paste tab', () => {
  it('adds three pasted links as three jobs in the selected format', async () => {
    const { mock, view, input } = await openPaste()
    fireEvent.click(view.getByRole('radio', { name: 'MP4' }))
    addLinks(input, `${YT('aaaaaaaaaaa')}\n${YT('bbbbbbbbbbb')}\n\n${YT('ccccccccccc')}`)
    expect((await view.findByTestId('paste-feedback')).textContent).toContain('Added 3 downloads to the queue.')
    const [requests] = mock.callsTo('jobs:addDownloads')[0]!
    expect(requests.map((r) => [r.link.videoId, r.format])).toEqual([
      ['aaaaaaaaaaa', 'mp4'],
      ['bbbbbbbbbbb', 'mp4'],
      ['ccccccccccc', 'mp4']
    ])
    expect(mock.jobs).toHaveLength(3)
    expect(input.value).toBe('')
  })

  it('queues recognised lines and reports "hello" as not a supported link (mixed input)', async () => {
    const { mock, view, input } = await openPaste()
    addLinks(input, 'https://youtu.be/ddddddddddd\nhttps://archive.org/details/live-at-the-hall\nhello')
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /^Add 2 files$/ }))
    const fb = await view.findByTestId('paste-feedback')
    expect(fb.textContent).toContain('Added 2 downloads to the queue.')
    expect(fb.textContent).toContain('“hello” is not a supported link.')
    expect(mock.jobs).toHaveLength(2)
    expect(input.value).toBe('hello')
  })

  it('says a link is already queued instead of creating a duplicate', async () => {
    const { mock, view, input } = await openPaste()
    addLinks(input, YT('eeeeeeeeeee'))
    await view.findByTestId('paste-feedback')
    addLinks(input, YT('eeeeeeeeeee'))
    await waitFor(() => expect(view.getByTestId('paste-feedback').textContent).toContain('Already queued'))
    expect(mock.jobs).toHaveLength(1)
  })

  it('asks "Just this video, or all 24?" for a video in a playlist, and queues the whole playlist on All', async () => {
    const { mock, input } = await openPaste()
    addLinks(input, `${YT('fffffffffff')}&list=PL123`)
    const dialog = await screen.findByRole('dialog', { name: 'Just this video, or all 24?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'All 24' }))
    await waitFor(() => expect(mock.callsTo('jobs:addDownloads')).toHaveLength(1))
    expect(mock.callsTo('jobs:addDownloads')[0]![0][0]!.playlistChoice).toBe('all')
    expect(mock.callsTo('links:playlistInfo')).toHaveLength(1)
  })

  it('queues only the linked video on "Just this video"', async () => {
    const { mock, input } = await openPaste()
    addLinks(input, `${YT('fffffffffff')}&list=PL123`)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Just this video' }))
    await waitFor(() => expect(mock.callsTo('jobs:addDownloads')).toHaveLength(1))
    expect(mock.callsTo('jobs:addDownloads')[0]![0][0]!.playlistChoice).toBe('video')
  })

  it('lists Internet Archive files with the MP3s preselected and the FLACs not, and allows changing the selection', async () => {
    const { mock, input } = await openPaste()
    addLinks(input, 'https://archive.org/details/album-item')
    const dialog = await screen.findByRole('dialog', { name: 'Choose files from “Live at the Hall”' })
    const box = (name: string) => within(dialog).getByRole('checkbox', { name: new RegExp(name.replace('.', '\\.')) }) as HTMLInputElement
    expect(box('01 Opening.mp3').checked).toBe(true)
    expect(box('02 Encore.mp3').checked).toBe(true)
    expect(box('01 Opening.flac').checked).toBe(false)
    expect(box('02 Encore.flac').checked).toBe(false)
    fireEvent.click(box('02 Encore.mp3'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 1 file' }))
    await waitFor(() => expect(mock.callsTo('jobs:addDownloads')).toHaveLength(1))
    const req = mock.callsTo('jobs:addDownloads')[0]![0][0]!
    expect(req.archiveFiles).toEqual(['01 Opening.mp3'])
    expect(mock.callsTo('links:archiveInfo')[0]![1]).toBe('mp3')
  })

  it('tells the user when an archive item will be converted', async () => {
    const mock = createMockApi()
    mock.archiveInfo = (link) => ({
      ok: true,
      value: { archiveId: link.archiveId!, title: 'FLAC only', needsConversion: true, files: [{ name: 'a.flac', format: 'Flac', sizeBytes: 1, kind: 'audio', preselected: true }] }
    })
    const { input } = await openPaste(mock)
    addLinks(input, 'https://archive.org/details/flac-only')
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('This item has no MP3 file. The best available file will be downloaded and converted to MP3.')
  })

  it('works offline: says links will download when back online and queues them as waiting for connection', async () => {
    const { mock, view, input } = await openPaste({ connectivity: 'offline' })
    expect(view.getByTestId('paste-offline').textContent).toContain('will download when the app is back online')
    addLinks(input, `${YT('ggggggggggg')}\nhttps://archive.org/details/item`)
    const fb = await view.findByTestId('paste-feedback')
    expect(fb.textContent).toContain("They'll start when the app is back online.")
    expect(mock.jobs.map((j) => j.state)).toEqual(['waiting_for_connection', 'waiting_for_connection'])
    expect(mock.callsTo('links:archiveInfo')).toHaveLength(0)
  })

  it('offline, a bare playlist URL is queued as "all" (expanded once online), never "Nothing was added."', async () => {
    const { mock, view, input } = await openPaste({ connectivity: 'offline' })
    expect(view.getByTestId('paste-offline').textContent).toContain('Playlists and Internet Archive items are split into separate downloads')
    addLinks(input, 'https://www.youtube.com/playlist?list=PL123')
    const fb = await view.findByTestId('paste-feedback')
    expect(fb.textContent).toContain('Added 1 download to the queue.')
    expect(fb.textContent).toContain('will be split into separate downloads once the app is back online')
    expect(fb.textContent).not.toContain('Nothing was added.')
    const [requests] = mock.callsTo('jobs:addDownloads')[0]!
    expect(requests).toEqual([expect.objectContaining({ playlistChoice: 'all', link: expect.objectContaining({ kind: 'youtube_playlist' }) })])
    expect(mock.jobs.map((j) => j.state)).toEqual(['waiting_for_connection'])
  })

  it('offline, "Whole playlist" and an archive item are queued for expansion once online', async () => {
    const { mock, view, input } = await openPaste({ connectivity: 'offline' })
    addLinks(input, `${YT('fffffffffff')}&list=PL123\nhttps://archive.org/details/item`)
    const dialog = await screen.findByRole('dialog', { name: 'Just this video, or the whole playlist?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Whole playlist' }))
    const fb = await view.findByTestId('paste-feedback')
    expect(fb.textContent).toContain('Playlists and Internet Archive items will be split into separate downloads once the app is back online.')
    const [requests] = mock.callsTo('jobs:addDownloads')[0]!
    expect(requests.map((r) => [r.link.kind, r.playlistChoice, r.archiveFiles])).toEqual([
      ['youtube_video_in_playlist', 'all', undefined],
      ['archive_item', undefined, undefined]
    ])
  })

  it('asks about the playlist without a count when offline', async () => {
    const { input } = await openPaste({ connectivity: 'offline' })
    addLinks(input, `${YT('fffffffffff')}&list=PL123`)
    expect(await screen.findByRole('dialog', { name: 'Just this video, or the whole playlist?' })).toBeTruthy()
  })

  it('Cmd+V with no text field focused adds the clipboard links to the input', async () => {
    const { input } = await openPaste()
    ;(document.activeElement as HTMLElement | null)?.blur()
    const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(ev, 'clipboardData', { value: { getData: () => `${YT('hhhhhhhhhhh')}\n${YT('iiiiiiiiiii')}` } })
    act(() => {
      document.body.dispatchEvent(ev)
    })
    expect(input.value).toBe(`${YT('hhhhhhhhhhh')}\n${YT('iiiiiiiiiii')}`)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('does not intercept paste when a text field is focused', async () => {
    const { input } = await openPaste()
    input.focus()
    const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(ev, 'clipboardData', { value: { getData: () => 'x' } })
    act(() => {
      input.dispatchEvent(ev)
    })
    expect(ev.defaultPrevented).toBe(false)
  })

  it('remembers the last format: MP4 is preselected next time', async () => {
    const { mock, view, input } = await openPaste()
    expect(view.getByRole('radio', { name: 'MP3' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(view.getByRole('radio', { name: 'MP4' }))
    addLinks(input, YT('jjjjjjjjjjj'))
    await view.findByTestId('paste-feedback')
    await waitFor(() => expect(mock.callsTo('settings:update')).toContainEqual([{ defaultFormat: 'mp4' }]))
    const { cleanup } = await import('@testing-library/react')
    cleanup()
    const again = await openPaste(createMockApi({ settings: mock.settings }))
    expect(again.view.getByRole('radio', { name: 'MP4' }).getAttribute('aria-checked')).toBe('true')
  })

  it('never calls the YouTube API, even with no key configured', async () => {
    const { mock, view, input } = await openPaste({ settings: { apiKeyStatus: 'missing' } })
    addLinks(input, YT('kkkkkkkkkkk'))
    await view.findByTestId('paste-feedback')
    expect(mock.callsTo('search:query')).toHaveLength(0)
    expect(mock.jobs).toHaveLength(1)
  })

  it('shows an error if the links cannot be processed', async () => {
    const { mock, view, input } = await openPaste()
    mock.failNext('links:parse', 'parser crashed')
    addLinks(input, YT('lllllllllll'))
    expect((await view.findByTestId('paste-error')).textContent).toContain("Couldn't add the links.")
  })

  it('disables Add while the box is empty', async () => {
    await openPaste()
    expect((screen.getByRole('button', { name: 'Add to queue' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
