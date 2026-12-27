// App shell (design D10/D11): boot data, sidebar, section routing, persistent player and shortcuts.
// Only the shell and the Search section are in the initial bundle; every other section is a lazy chunk.

import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type LazyExoticComponent } from 'react'
import type { MediaShelfApi } from '@shared/ipc'
import type { Connectivity } from '@shared/types'
import { ApiProvider, useApi } from './api/client'
import { AppProvider, SECTIONS, useApp, type BootData, type Section } from './state/app'
import { PlayerProvider, usePlayer } from './player/Player'
import { Sidebar } from './components/Sidebar'
import { Loading, StateMessage } from './components/StateMessage'
import { isTextField } from './lib/dom'
import SearchSection from './sections/SearchSection'

type Loader = () => Promise<{ default: ComponentType }>

export const SECTION_LOADERS: Record<Exclude<Section, 'search'>, Loader> = {
  paste: () => import('./sections/PasteSection'),
  convert: () => import('./sections/ConvertSection'),
  activity: () => import('./sections/ActivitySection'),
  library: () => import('./sections/LibrarySection'),
  history: () => import('./sections/HistorySection'),
  settings: () => import('./sections/SettingsSection')
}

const LAZY: Record<Exclude<Section, 'search'>, LazyExoticComponent<ComponentType>> = {
  paste: lazy(SECTION_LOADERS.paste),
  convert: lazy(SECTION_LOADERS.convert),
  activity: lazy(SECTION_LOADERS.activity),
  library: lazy(SECTION_LOADERS.library),
  history: lazy(SECTION_LOADERS.history),
  settings: lazy(SECTION_LOADERS.settings)
}

function prefetch(section: Section) {
  if (section !== 'search') void SECTION_LOADERS[section]().catch(() => undefined)
}

export function App({ api }: { api: MediaShelfApi }) {
  return (
    <ApiProvider api={api}>
      <Boot />
    </ApiProvider>
  )
}

function Boot() {
  const api = useApi()
  const [boot, setBoot] = useState<BootData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    // connectivity:get answers once the startup probe settles (up to ~1.5 s). The shell doesn't wait for it: it
    // renders as soon as platform and settings arrive, and AppProvider applies the settled state when it comes.
    let settled: Connectivity | null = null
    const connectivity = api.invoke('connectivity:get').then(
      (c) => (settled = c),
      () => 'online' as const
    )
    Promise.all([api.invoke('app:getPlatform'), api.invoke('settings:get')]).then(
      ([platform, settings]) => {
        if (!live) return
        document.documentElement.dataset['platform'] = platform
        setBoot({ platform, settings, connectivity: settled, settledConnectivity: connectivity })
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [api, attempt])

  if (error) {
    return (
      <div className="app app--boot-error">
        <div className="titlebar" aria-hidden="true" />
        <StateMessage
          title="media-shelf couldn't start."
          tone="error"
          role="alert"
          actions={
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                setError(null)
                setAttempt((a) => a + 1)
              }}
            >
              Try again
            </button>
          }
        >
          {error}
        </StateMessage>
      </div>
    )
  }
  if (!boot) return <div className="app app--booting" aria-busy="true"><div className="titlebar" aria-hidden="true" /></div>
  return (
    <AppProvider boot={boot}>
      <PlayerProvider>
        <Shell />
      </PlayerProvider>
    </AppProvider>
  )
}

function useShortcuts() {
  const { platform, focusSearch } = useApp()
  const player = usePlayer()
  const playerRef = useRef(player)
  playerRef.current = player
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = platform === 'darwin' ? e.metaKey : e.ctrlKey
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusSearch()
        return
      }
      const isSpace = e.key === ' ' || e.code === 'Space'
      if (!isSpace || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      // Space belongs to text fields; only toggle playback when none is focused.
      if (isTextField(document.activeElement) || isTextField(e.target as Element)) return
      if (!playerRef.current.current || document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      playerRef.current.toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [platform, focusSearch])
}

function Shell() {
  const app = useApp()
  const player = usePlayer()
  useShortcuts()

  // Sections stay mounted once visited (hidden when inactive) so their state survives switching.
  const visitedRef = useRef(new Set<Section>())
  visitedRef.current.add(app.section)

  // Warm the other section chunks once the starting section is usable, so later switches are instant.
  useEffect(() => {
    if (!app.inputReady) return
    const run = () => (Object.keys(SECTION_LOADERS) as Section[]).forEach(prefetch)
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 3000 })
    else setTimeout(run, 1500)
  }, [app.inputReady])

  const classes = ['app', `platform-${app.platform}`]
  if (player.mode) classes.push(`app--${player.mode}-player`)

  return (
    <div className={classes.join(' ')}>
      <div className="titlebar" aria-hidden="true" />
      <Sidebar onNavigateIntent={prefetch} />
      <main className="main">
        {SECTIONS.map(({ id, label }) => {
          if (!visitedRef.current.has(id)) return null
          const Comp = id === 'search' ? SearchSection : LAZY[id]
          return (
            <section key={id} className="section" hidden={app.section !== id} aria-label={label} data-section={id}>
              <Suspense fallback={<Loading />}>
                <Comp />
              </Suspense>
            </section>
          )
        })}
      </main>
    </div>
  )
}
