// Settings (3.3) and startup timing display (2.7): scenarios in specs/app-settings.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { fireEvent, isShown, openSection, renderApp, screen, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

async function openSettings(opts: Parameters<typeof renderApp>[0] = {}) {
  const r = await renderApp(opts)
  const view = await openSection('Settings', 'settings')
  return { ...r, view }
}

function saveKey(view: ReturnType<typeof within>, key: string) {
  fireEvent.change(view.getByLabelText('API key', { exact: true }), { target: { value: key } })
  fireEvent.click(view.getByRole('button', { name: 'Save key' }))
}

describe('Settings: API key', () => {
  it('shows instructions when no key is saved', async () => {
    const { view } = await openSettings({ settings: { apiKeyStatus: 'missing' } })
    expect(view.getByTestId('key-status').textContent).toContain('No key saved')
    expect(view.getByRole('list', { name: 'How to get a YouTube API key' })).toBeTruthy()
  })

  it('saving a valid key makes Search available', async () => {
    const { mock, view } = await openSettings({ settings: { apiKeyStatus: 'missing' } })
    saveKey(view, 'AIza-good')
    expect(await view.findByText('Key saved. YouTube search is ready.')).toBeTruthy()
    expect(view.getByTestId('key-status').textContent).toBe('Key saved and working.')
    expect(mock.callsTo('settings:setApiKey')).toEqual([['AIza-good']])
    await openSection('Search', 'search')
    expect(screen.queryByTestId('search-no-key')).toBeNull()
    expect(screen.getByTestId('search-idle')).toBeTruthy()
  })

  it('reports an invalid key and Search stays unavailable', async () => {
    const { view } = await openSettings({ settings: { apiKeyStatus: 'missing' } })
    saveKey(view, 'bad-key')
    expect(await view.findByText(/This key is invalid/)).toBeTruthy()
    expect(view.getByTestId('key-status').textContent).toContain('YouTube rejected this key')
    await openSection('Search', 'search')
    expect(screen.getByTestId('search-invalid-key')).toBeTruthy()
  })

  it('offline save: stored as unchecked with the deferred-check message', async () => {
    const m = createMockApi({ settings: { apiKeyStatus: 'missing' } })
    const { view } = await openSettings(m)
    act(() => m.setConnectivity('offline'))
    expect(view.getByText("You're offline. A key you save now will be checked when the app is back online.")).toBeTruthy()
    saveKey(view, 'AIza-later')
    expect(await view.findByText("Saved. You're offline, so the key will be checked when the app is back online.")).toBeTruthy()
    expect(view.getByTestId('key-status').textContent).toBe('Key saved. It will be checked when the app is back online.')
    expect(m.settings.apiKeyStatus).toBe('unchecked')
  })

  it('online save that could not be validated does not claim to be offline', async () => {
    const m = createMockApi({ settings: { apiKeyStatus: 'missing' } })
    m.setApiKeyResult = 'unchecked'
    const { view } = await openSettings(m)
    saveKey(view, 'AIza-maybe')
    expect(await view.findByText('Saved. Couldn’t check the key right now; it will be checked again later.')).toBeTruthy()
    expect(view.queryByText(/You're offline/)).toBeNull()
    expect(view.getByTestId('key-status').textContent).toBe('Key saved. It hasn’t been checked yet; it will be checked again later.')
  })

  it('removes a key', async () => {
    const { view } = await openSettings()
    fireEvent.click(view.getByRole('button', { name: 'Remove key' }))
    await waitFor(() => expect(view.getByTestId('key-status').textContent).toContain('No key saved'))
  })
})

describe('Settings: folder, formats, history', () => {
  it('choosing a folder updates it for new downloads', async () => {
    const { view } = await openSettings()
    expect(view.getByTestId('download-folder').textContent).toBe('/Users/me/Downloads')
    fireEvent.click(view.getByRole('button', { name: 'Choose…' }))
    await waitFor(() => expect(view.getByTestId('download-folder').textContent).toBe('/Volumes/External/Media'))
    expect(view.getByText('New downloads will be saved here.')).toBeTruthy()
  })

  it('rejects a read-only folder with a message and keeps the previous folder', async () => {
    const m = createMockApi()
    m.chooseFolderResult = { ok: false, error: { code: 'folder_not_writable', message: '' } }
    const { view } = await openSettings(m)
    fireEvent.click(view.getByRole('button', { name: 'Choose…' }))
    expect(await view.findByText(/can't write to that folder, so the download folder wasn't changed/)).toBeTruthy()
    expect(view.getByTestId('download-folder').textContent).toBe('/Users/me/Downloads')
  })

  it('does nothing when the folder picker is cancelled', async () => {
    const m = createMockApi()
    m.chooseFolderResult = { ok: true, value: null }
    const { view } = await openSettings(m)
    fireEvent.click(view.getByRole('button', { name: 'Choose…' }))
    await waitFor(() => expect(m.callsTo('settings:chooseDownloadFolder')).toHaveLength(1))
    expect(view.getByTestId('download-folder').textContent).toBe('/Users/me/Downloads')
  })

  it('changes default format, MP3 quality, MP4 resolution and conversion output', async () => {
    const { mock, view } = await openSettings()
    fireEvent.change(view.getByLabelText('Default format'), { target: { value: 'mp4' } })
    fireEvent.change(view.getByLabelText('MP3 quality'), { target: { value: '192' } })
    fireEvent.change(view.getByLabelText('MP4 maximum resolution'), { target: { value: '720' } })
    fireEvent.change(view.getByLabelText('Save conversions to'), { target: { value: 'next_to_original' } })
    await waitFor(() => expect(mock.callsTo('settings:update')).toHaveLength(4))
    expect(mock.settings).toMatchObject({ defaultFormat: 'mp4', mp3Bitrate: 192, mp4MaxHeight: 720, conversionOutput: 'next_to_original' })
    expect((view.getByLabelText('MP3 quality') as HTMLSelectElement).value).toBe('192')
  })

  it('"Pause history" here is the same state History shows', async () => {
    const { mock, view } = await openSettings()
    fireEvent.click(view.getByRole('switch', { name: 'Pause history' }))
    await waitFor(() => expect(mock.settings.historyPaused).toBe(true))
    const history = await openSection('History', 'history')
    expect(await history.findByTestId('history-paused')).toBeTruthy()
    expect(history.getByRole('button', { name: 'Resume history' })).toBeTruthy()
  })
})

describe('Settings: bundled tools and startup timing', () => {
  it('shows yt-dlp and ffmpeg versions and the last update time', async () => {
    const { view } = await openSettings()
    const info = await view.findByTestId('tool-info')
    expect(info.textContent).toContain('2026.12.01')
    expect(info.textContent).toContain('7.1')
    expect(info.textContent).toMatch(/2026/)
  })

  it('"Check for yt-dlp update" installs a newer version and shows it', async () => {
    const { view } = await openSettings()
    await view.findByTestId('tool-info')
    fireEvent.click(view.getByRole('button', { name: 'Check for yt-dlp update' }))
    expect(await view.findByText('yt-dlp updated to 2026.12.24.')).toBeTruthy()
    expect(view.getByTestId('tool-info').textContent).toContain('2026.12.24')
  })

  it('says when yt-dlp is already up to date, and explains offline', async () => {
    const m = createMockApi()
    m.toolUpdateVersion = null
    const { view } = await openSettings(m)
    await view.findByTestId('tool-info')
    fireEvent.click(view.getByRole('button', { name: 'Check for yt-dlp update' }))
    expect(await view.findByText('yt-dlp is up to date.')).toBeTruthy()
    act(() => m.setConnectivity('offline'))
    fireEvent.click(view.getByRole('button', { name: 'Check for yt-dlp update' }))
    expect(await view.findByText("You're offline. Check again when the app is back online.")).toBeTruthy()
  })

  it('shows an error if tool info cannot be read', async () => {
    const m = createMockApi()
    m.failNext('tools:getInfo', 'no binary')
    const { view } = await openSettings(m)
    expect(await view.findByText(/Couldn't read tool versions/)).toBeTruthy()
  })

  it('shows launch-to-visible and launch-to-usable times for the latest start in ms', async () => {
    const { view } = await openSettings()
    const metrics = view.getByTestId('startup-metrics')
    await waitFor(() => expect(metrics.textContent).toContain('312 ms'))
    expect(metrics.textContent).toContain('845 ms')
  })

  it('Settings is reachable from Search when no key is set', async () => {
    await renderApp({ settings: { apiKeyStatus: 'missing' } })
    fireEvent.click(within(screen.getByTestId('search-no-key')).getByRole('button', { name: 'Open Settings' }))
    await waitFor(() => expect(isShown('settings')).toBe(true))
  })
})
