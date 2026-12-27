// App shell: sidebar navigation (2.4), theming tokens (2.5), shortcuts (2.6), input-ready (2.7),
// offline indicator and offline starting section (4.2).
/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import html from '../index.html?raw'
import { fireEvent, isShown, navButton, openSection, renderApp, screen, sectionEl, sidebar, waitFor } from './test/utils'
import { createMockApi } from './mocks/mockApi'

describe('sidebar navigation', () => {
  it('lists the seven sections in order', async () => {
    await renderApp()
    const labels = sidebar()
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(labels).toEqual(['Search', 'Paste', 'Convert', 'Activity', 'Library', 'History', 'Settings'])
  })

  it('shows each section and highlights it when clicked', async () => {
    await renderApp()
    const sections = [
      ['Paste', 'paste', 'Paste links'],
      ['Convert', 'convert', 'Convert files'],
      ['Activity', 'activity', 'Activity'],
      ['Library', 'library', 'Library'],
      ['History', 'history', 'History'],
      ['Settings', 'settings', 'Settings'],
      ['Search', 'search', null]
    ] as const
    for (const [label, id, heading] of sections) {
      const view = await openSection(label, id)
      expect(navButton(label).getAttribute('aria-current')).toBe('page')
      if (heading) expect(view.getByRole('heading', { level: 1, name: heading })).toBeTruthy()
      for (const [, other] of sections) if (other !== id) expect(isShown(other)).toBe(false)
      expect(sidebar().getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page')).toHaveLength(1)
    }
  })

  it('keeps a section mounted after leaving it, so its state survives', async () => {
    await renderApp()
    const box = screen.getByRole('searchbox', { name: 'Search YouTube' }) as HTMLInputElement
    fireEvent.change(box, { target: { value: 'kept query' } })
    await openSection('Library', 'library')
    await openSection('Search', 'search')
    expect((screen.getByRole('searchbox', { name: 'Search YouTube' }) as HTMLInputElement).value).toBe('kept query')
  })
})

describe('startup', () => {
  it('opens on Search with the box focused when online, and marks input ready once', async () => {
    const { mock } = await renderApp({ connectivity: 'online' })
    const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(isShown('search')).toBe(true)
    expect(navButton('Search').getAttribute('aria-current')).toBe('page')
    await waitFor(() => expect(mock.callsTo('app:markInputReady')).toHaveLength(1))
  })

  it('opens on Library when offline at startup and shows the Offline indicator', async () => {
    const { mock } = await renderApp({ connectivity: 'offline', library: 3 })
    await waitFor(() => expect(isShown('library')).toBe(true))
    expect(isShown('search')).toBe(false)
    expect(navButton('Library').getAttribute('aria-current')).toBe('page')
    expect(screen.getByTestId('offline-indicator').textContent).toContain('Offline')
    await waitFor(() => expect(mock.callsTo('app:markInputReady')).toHaveLength(1))
  })

  it('renders the shell before the startup connectivity probe settles, then switches Search -> Library if it settles offline', async () => {
    const mock = createMockApi({ connectivity: 'offline', library: 2 })
    const release = mock.hold('connectivity:get') // the startup probe is still running
    await renderApp(mock)
    // The shell is usable right away (provisionally online: Search).
    expect(isShown('search')).toBe(true)
    await waitFor(() => expect(mock.callsTo('app:markInputReady')).toHaveLength(1))
    act(() => release())
    await waitFor(() => expect(isShown('library')).toBe(true))
    expect(navButton('Library').getAttribute('aria-current')).toBe('page')
    expect(screen.getByTestId('offline-indicator').textContent).toContain('Offline')
    expect(mock.callsTo('app:markInputReady')).toHaveLength(1)
  })

  it('stays where the user is if they interacted before the startup probe settled offline', async () => {
    const mock = createMockApi({ connectivity: 'offline' })
    const release = mock.hold('connectivity:get')
    await renderApp(mock)
    const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
    fireEvent.keyDown(box, { key: 'a' })
    fireEvent.change(box, { target: { value: 'a' } })
    act(() => release())
    await waitFor(() => expect(screen.getByTestId('offline-indicator').textContent).toContain('Offline'))
    expect(isShown('search')).toBe(true)
  })

  it('only loads Search eagerly: other sections are not mounted until visited', async () => {
    await renderApp()
    expect(document.querySelector('[data-section="library"]')).toBeNull()
    expect(document.querySelector('[data-section="settings"]')).toBeNull()
  })

  it('shows an error with Try again when boot data fails to load', async () => {
    const mock = createMockApi()
    mock.failNext('settings:get', 'IPC down')
    const { App } = await import('./App')
    const { render } = await import('@testing-library/react')
    render(<App api={mock.api} />)
    expect(await screen.findByText("media-shelf couldn't start.")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('navigation', { name: 'Sections' })).toBeTruthy()
  })
})

describe('offline indicator', () => {
  it('appears when going offline and disappears when back online', async () => {
    const { mock } = await renderApp()
    expect(screen.queryByTestId('offline-indicator')).toBeNull()
    act(() => mock.setConnectivity('offline'))
    expect(screen.getByTestId('offline-indicator')).toBeTruthy()
    act(() => mock.setConnectivity('online'))
    expect(screen.queryByTestId('offline-indicator')).toBeNull()
  })
})

describe('keyboard shortcuts', () => {
  it('Cmd+K on macOS shows Search with the box focused from any section', async () => {
    await renderApp({ platform: 'darwin' })
    await openSection('Activity', 'activity')
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    await waitFor(() => expect(isShown('search')).toBe(true))
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search YouTube' }))
  })

  it('Ctrl+K on Windows shows Search with the box focused', async () => {
    await renderApp({ platform: 'win32' })
    await openSection('Settings', 'settings')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await waitFor(() => expect(isShown('search')).toBe(true))
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search YouTube' }))
  })

  it('Space in the search box is typed and does not toggle playback', async () => {
    await renderApp()
    const box = screen.getByRole('searchbox', { name: 'Search YouTube' })
    box.focus()
    const notPrevented = fireEvent.keyDown(box, { key: ' ', code: 'Space' })
    expect(notPrevented).toBe(true)
  })
})

describe('window chrome and theme', () => {
  it('marks the platform so the title-bar region can be laid out', async () => {
    await renderApp({ platform: 'win32' })
    expect(document.documentElement.dataset['platform']).toBe('win32')
    expect(document.querySelector('.app.platform-win32')).toBeTruthy()
    expect(document.querySelector('.titlebar')).toBeTruthy()
  })

  it('is dark-first and follows the system appearance live via prefers-color-scheme', () => {
    // Vitest strips CSS imports, so read the stylesheet from disk.
    const css = readFileSync('src/renderer/src/styles/global.css', 'utf8')
    expect(css).toMatch(/color-scheme:\s*dark light/)
    expect(css).toMatch(/@media \(prefers-color-scheme: light\)/)
    expect(css).toMatch(/-webkit-app-region:\s*drag/)
    expect(css).toMatch(/-webkit-app-region:\s*no-drag/)
  })

  it('allows the YouTube IFrame API and media: scheme in the CSP', () => {
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? ''
    expect(csp).toMatch(/script-src[^;]*https:\/\/www\.youtube\.com/)
    expect(csp).toMatch(/frame-src[^;]*https:\/\/www\.youtube\.com/)
    expect(csp).toMatch(/img-src[^;]*media:[^;]*https:\/\/i\.ytimg\.com/)
    expect(csp).toMatch(/media-src[^;]*media:/)
    expect(html).toContain('strict-origin-when-cross-origin')
  })
})

it('section element exists for the starting section', async () => {
  await renderApp()
  expect(sectionEl('search')).toBeTruthy()
})
