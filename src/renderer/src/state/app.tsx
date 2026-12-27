// App-wide state: platform, connectivity, settings, the current section and cross-section requests
// (focus search, run a search from History). Kept small so the shell stays cheap to render.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
  settings: Settings
  /** Connectivity if the startup probe had already settled when the shell rendered, else null (provisionally online). */
  connectivity: Connectivity | null
  /** Resolves with the first settled connectivity state (the startup probe). */
  settledConnectivity?: Promise<Connectivity>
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
  const [connectivity, setConnectivity] = useState<Connectivity>(boot.connectivity ?? 'online')
  const [settings, setSettings] = useState<Settings>(boot.settings)
  const [startSection, setStartSection] = useState<Section>(() => startSectionFor(boot.connectivity ?? 'online'))
  const [section, setSection] = useState<Section>(startSection)
  const [focusSearchToken, setFocusToken] = useState(0)
  const [pendingSearch, setPendingSearch] = useState<AppState['pendingSearch']>(null)
  const [inputReady, setInputReady] = useState(false)
  const readyRef = useRef(false)

  // Startup: until the first connectivity state settles, the shell shows Search provisionally. If it settles
  // offline and the user hasn't interacted yet, switch to Library (the offline starting section).
  const settledRef = useRef(boot.connectivity !== null)
  const interactedRef = useRef(false)
  const sectionRef = useRef(section)
  sectionRef.current = section
  const settle = useCallback((c: Connectivity) => {
    if (settledRef.current) return
    settledRef.current = true
    if (c === 'offline' && !interactedRef.current && sectionRef.current === 'search') {
      setStartSection('library')
      setSection('library')
    }
  }, [])
  useEffect(() => {
    if (settledRef.current) return
    const mark = () => {
      interactedRef.current = true
    }
    window.addEventListener('pointerdown', mark, true)
    window.addEventListener('keydown', mark, true)
    let live = true
    boot.settledConnectivity?.then((c) => {
      if (!live || settledRef.current) return
      setConnectivity(c)
      settle(c)
    })
    return () => {
      live = false
      window.removeEventListener('pointerdown', mark, true)
      window.removeEventListener('keydown', mark, true)
    }
  }, [boot.settledConnectivity, settle])

  useApiEvent('connectivity:changed', (c) => {
    setConnectivity(c)
    settle(c)
  })
  useApiEvent('settings:changed', setSettings)

  const navigate = useCallback((s: Section) => {
    interactedRef.current = true
    setSection(s)
  }, [])
  const focusSearch = useCallback(() => {
    interactedRef.current = true
    setSection('search')
    setFocusToken((t) => t + 1)
  }, [])
  const runSearch = useCallback((query: string) => {
    interactedRef.current = true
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
