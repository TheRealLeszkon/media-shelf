// Convert UI (9.2): renderer-visible scenarios in specs/file-conversion.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

function drop(names: string[]) {
  const files = names.map((n) => new File(['x'], n))
  fireEvent.drop(screen.getByTestId('dropzone'), { dataTransfer: { files } })
}

async function openConvert(opts: Parameters<typeof renderApp>[0] = {}) {
  const r = await renderApp(opts)
  const view = await openSection('Convert', 'convert')
  return { ...r, view }
}

describe('Convert', () => {
  it('lists two dropped video files with their names and sizes', async () => {
    const { mock, view } = await openConvert()
    drop(['trip.mov', 'party.mp4'])
    const list = await view.findByRole('list', { name: 'Files to convert' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent).toContain('trip.mov')
    expect(items[0]!.textContent).toMatch(/\d+(\.\d)? MB/)
    expect(items[1]!.textContent).toContain('party.mp4')
    expect(mock.callsTo('convert:probe')[0]![0]).toEqual(['/Users/me/Dropped/trip.mov', '/Users/me/Dropped/party.mp4'])
  })

  it('rejects a file with no readable audio or video by name and keeps the others listed', async () => {
    const { view } = await openConvert()
    drop(['notes.txt', 'trip.mov'])
    expect((await view.findByTestId('convert-rejected')).textContent).toContain('“notes.txt” can\'t be converted')
    const list = view.getByRole('list', { name: 'Files to convert' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(list.textContent).toContain('trip.mov')
  })

  it('adds files from the file picker', async () => {
    const mock = createMockApi()
    mock.pickFilesResult = ['/Videos/a.mkv']
    const { view } = await openConvert(mock)
    fireEvent.click(view.getByRole('button', { name: 'Choose files…' }))
    expect((await view.findByRole('list', { name: 'Files to convert' })).textContent).toContain('a.mkv')
  })

  it('shows Extract audio and MP4 compatible as unavailable for an audio-only file', async () => {
    const { view } = await openConvert()
    drop(['song.mp3'])
    await view.findByRole('list', { name: 'Files to convert' })
    fireEvent.click(view.getByRole('radio', { name: /Extract audio/ }))
    expect(view.getByText("Extract audio isn't available for this file")).toBeTruthy()
    expect((view.getByRole('button', { name: /^Convert 0 files$/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(view.getByRole('radio', { name: /MP4 compatible/ }))
    expect(view.getByText("MP4 compatible isn't available for this file")).toBeTruthy()
    fireEvent.click(view.getByRole('radio', { name: /MP3 320/ }))
    expect(view.queryByText(/isn't available for this file/)).toBeNull()
  })

  it('queues one conversion job per listed file, and they appear in Activity', async () => {
    const { mock, view } = await openConvert()
    drop(['a.mov', 'b.mov', 'c.mov'])
    await view.findByRole('list', { name: 'Files to convert' })
    fireEvent.click(view.getByRole('radio', { name: /MP4 smaller/ }))
    fireEvent.click(view.getByRole('button', { name: 'Convert 3 files' }))
    expect(await view.findByText('Added 3 conversions to Activity.')).toBeTruthy()
    const [reqs] = mock.callsTo('jobs:addConversions')[0]!
    expect(reqs.map((r) => [r.inputPath, r.preset, r.output])).toEqual([
      ['/Users/me/Dropped/a.mov', 'mp4_smaller', 'download_folder'],
      ['/Users/me/Dropped/b.mov', 'mp4_smaller', 'download_folder'],
      ['/Users/me/Dropped/c.mov', 'mp4_smaller', 'download_folder']
    ])
    const activity = await openSection('Activity', 'activity')
    expect(await activity.findAllByTestId('job-row')).toHaveLength(3)
  })

  it('saves next to the original when chosen, and remembers the choice', async () => {
    const { mock, view } = await openConvert()
    drop(['trip.mov'])
    await view.findByRole('list', { name: 'Files to convert' })
    fireEvent.click(view.getByRole('radio', { name: 'Next to original' }))
    fireEvent.click(view.getByRole('radio', { name: /MP4 compatible/ }))
    fireEvent.click(view.getByRole('button', { name: 'Convert 1 file' }))
    await waitFor(() => expect(mock.callsTo('jobs:addConversions')).toHaveLength(1))
    expect(mock.callsTo('jobs:addConversions')[0]![0][0]).toEqual({ inputPath: '/Users/me/Dropped/trip.mov', preset: 'mp4_compatible', output: 'next_to_original' })
    expect(mock.callsTo('settings:update')).toContainEqual([{ conversionOutput: 'next_to_original' }])
  })

  it('suggests the download folder exactly once when a next-to-original conversion fails as unwritable', async () => {
    const mock = createMockApi()
    // The message main produces for this failure (executors.ts) already carries the suggestion.
    const message = 'The original file’s folder can’t be written to. Choose “Download folder” as the output and try again.'
    mock.jobs = [mock.makeJob({ kind: 'conversion', title: 'trip.mov', preset: 'mp4_compatible', format: 'mp4', state: 'failed', error: { code: 'folder_not_writable', message } })]
    await renderApp(mock)
    const activity = await openSection('Activity', 'activity')
    const text = (await activity.findByTestId('job-row')).textContent ?? ''
    expect(text).toContain(message)
    expect(text.match(/download folder/gi)).toHaveLength(1)
  })

  it('works offline and says so', async () => {
    const { mock, view } = await openConvert({ connectivity: 'offline' })
    expect(view.getByTestId('convert-offline').textContent).toContain('Conversion works without an internet connection.')
    drop(['a.mov'])
    await view.findByRole('list', { name: 'Files to convert' })
    fireEvent.click(view.getByRole('button', { name: 'Convert 1 file' }))
    await waitFor(() => expect(mock.jobs).toHaveLength(1))
    expect(mock.jobs[0]!.state).toBe('waiting')
  })

  it('shows loading while reading files and an error if probing fails', async () => {
    const mock = createMockApi()
    const { view } = await openConvert(mock)
    const release = mock.hold('convert:probe')
    drop(['a.mov'])
    expect(await view.findByText('Reading files…')).toBeTruthy()
    mock.failNext('convert:probe', 'ffprobe missing')
    act(() => release())
    expect(await view.findByText(/Couldn't read the files\. ffprobe missing/)).toBeTruthy()
  })

  it('starts with an empty drop area', async () => {
    const { view } = await openConvert()
    expect(view.getByText('Drop audio or video files here')).toBeTruthy()
    expect(view.queryByRole('list', { name: 'Files to convert' })).toBeNull()
  })
})
