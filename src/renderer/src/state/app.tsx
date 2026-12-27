// App-wide state: platform, connectivity, settings, the current section and cross-section requests
// (focus search, run a search from History). Kept small so the shell stays cheap to render.

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Connectivity, Platform, Settings } from '@shared/types'
import { useApi, useApiEvent } from '../api/client'

export type Section = 'search' | 'paste' | 'convert' | 'activity' | 'library' | 'history' | 'settings'

export const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'search', label: 'Search' },
  { id: 'paste', label: 'Paste' },
  { id: 'convert', label: 'Convert' },
  { id: 'activity', label: 'Activity' },
  { id: 'library', label: 'Library' },
  { id: 'history', label: 'History' },
  { id: 'settings', label: 'Settings' }
]

export interface BootData {
  platform: Platform
  connectivity: Connectivity
  settings: Settings
}

export interface AppState {
  platform: Platform
  connectivity: Connectivity
  settings: Settings
  setSettings(s: Settings): void
  section: Section
  startSection: Section
  navigate(section: Section): void
  /** Incremented each time something asks Search to focus its box. */
  focusSearchToken: number
  focusSearch(): void
  /** A query another section wants Search to run (History re-search). */
  pendingSearch: { query: string; token: number } | null
  runSearch(query: string): void
  /** Called by the starting section once its input is usable. Idempotent. */
  markInputReady(): void
  inputReady: boolean
}

const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp outside AppProvider')
  return ctx
}

export function startSectionFor(connectivity: Connectivity): Section {
  return connectivity === 'offline' ? 'library' : 'search'
}

export function AppProvider({ boot, children }: { boot: BootData; children: ReactNode }) {
  const api = useApi()
  const [connectivity, setConnectivity] = useState<Connectivity>(boot.connectivity)
  const [settings, setSettings] = useState<Settings>(boot.settings)
  const [startSection] = useState<Section>(() => startSectionFor(boot.connectivity))
  const [section, setSection] = useState<Section>(startSection)
  const [focusSearchToken, setFocusToken] = useState(0)
  const [pendingSearch, setPendingSearch] = useState<AppState['pendingSearch']>(null)
  const [inputReady, setInputReady] = useState(false)
  const readyRef = useRef(false)

  useApiEvent('connectivity:changed', setConnectivity)
  useApiEvent('settings:changed', setSettings)

  const navigate = useCallback((s: Section) => setSection(s), [])
  const focusSearch = useCallback(() => {
    setSection('search')
    setFocusToken((t) => t + 1)
  }, [])
  const runSearch = useCallback((query: string) => {
    setSection('search')
    setPendingSearch((p) => ({ query, token: (p?.token ?? 0) + 1 }))
  }, [])
  const markInputReady = useCallback(() => {
    if (readyRef.current) return
    readyRef.current = true
    setInputReady(true)
    void api.invoke('app:markInputReady').catch(() => undefined)
  }, [api])

  const value = useMemo<AppState>(
    () => ({
      platform: boot.platform,
      connectivity,
      settings,
      setSettings,
      section,
      startSection,
      navigate,
      focusSearchToken,
      focusSearch,
      pendingSearch,
      runSearch,
      markInputReady,
      inputReady
    }),
    [boot.platform, connectivity, settings, section, startSection, navigate, focusSearchToken, focusSearch, pendingSearch, runSearch, markInputReady, inputReady]
  )
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}
