// Shared helpers for renderer tests: render the whole app against the in-memory mock API.
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect } from 'vitest'
import { App } from '../App'
import { createMockApi, MockMediaShelf, type MockOptions } from '../mocks/mockApi'
import { uninstallFakeYouTube } from '../mocks/fakeYouTube'
import { resetYouTubeApiForTests } from '../player/youtube'
import type { Section } from '../state/app'

// jsdom does not implement media playback; emulate play/pause state and events.
type MediaWithState = HTMLMediaElement & { __paused?: boolean }
function installMediaStubs() {
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: MediaWithState) {
      return this.__paused ?? true
    }
  })
  HTMLMediaElement.prototype.play = function (this: MediaWithState) {
    this.__paused = false
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  }
  HTMLMediaElement.prototype.pause = function (this: MediaWithState) {
    if (this.__paused === false) {
      this.__paused = true
      this.dispatchEvent(new Event('pause'))
    }
  }
  HTMLMediaElement.prototype.load = function () {}
}
installMediaStubs()

beforeEach(() => {
  resetYouTubeApiForTests()
  uninstallFakeYouTube()
  document.head.querySelectorAll('script[src*="youtube"]').forEach((s) => s.remove())
})

afterEach(() => {
  cleanup()
})

export async function renderApp(opts: MockOptions | MockMediaShelf = {}) {
  const mock = opts instanceof MockMediaShelf ? opts : createMockApi(opts)
  const utils = render(<App api={mock.api} />)
  await screen.findByRole('navigation', { name: 'Sections' })
  return { mock, ...utils }
}

export function sidebar() {
  return within(screen.getByRole('navigation', { name: 'Sections' }))
}

export function navButton(label: string) {
  return sidebar().getByRole('button', { name: new RegExp(`^${label}$`) })
}

export function sectionEl(id: Section): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-section="${id}"]`)
  if (!el) throw new Error(`section ${id} not mounted`)
  return el
}

export function isShown(id: Section): boolean {
  const el = document.querySelector<HTMLElement>(`[data-section="${id}"]`)
  return !!el && !el.hidden
}

/** Opens a section from the sidebar and waits for its lazy chunk. */
export async function openSection(label: string, id: Section) {
  fireEvent.click(navButton(label))
  await waitFor(() => expect(isShown(id)).toBe(true))
  // Wait for the lazy chunk (the Suspense fallback reads exactly "Loading…").
  await waitFor(() => expect(sectionEl(id).querySelector('.section-layout')).not.toBeNull())
  return within(sectionEl(id))
}

export function playerHost(): HTMLElement {
  return screen.getByTestId('player-host')
}

export { fireEvent, screen, within, waitFor }
