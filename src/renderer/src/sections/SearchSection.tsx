// Search (task 5.2, 8.8): focused search box, results with Play and Download, and one message per error state.
import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { SearchErrorCode, SearchResult } from '@shared/types'
import { useApi } from '../api/client'
import { useApp } from '../state/app'
import { PlayerAnchor, usePlayer } from '../player/Player'
import { Loading, StateMessage } from '../components/StateMessage'
import { KeyInstructions } from '../components/KeyInstructions'
import { IconSearch } from '../components/Icons'
import { formatDuration } from '../lib/format'
import { hideBrokenImage } from '../lib/dom'

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading'; query: string }
  | { kind: 'results'; query: string; results: SearchResult[] }
  | { kind: 'error'; query: string; code: SearchErrorCode; message: string }

type DownloadState = 'adding' | 'queued' | 'duplicate' | 'failed'

export default function SearchSection() {
  const api = useApi()
  const app = useApp()
  const player = usePlayer()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [state, setState] = useState<SearchState>({ kind: 'idle' })
  const [downloads, setDownloads] = useState<Record<string, DownloadState>>({})
  const runRef = useRef(0)

  const search = useCallback(
    async (raw: string) => {
      const q = raw.trim()
      if (!q) return
      const run = ++runRef.current
      setState({ kind: 'loading', query: q })
      try {
        const res = await api.invoke('search:query', q)
        if (run !== runRef.current) return
        setState(res.ok ? { kind: 'results', query: q, results: res.value.results } : { kind: 'error', query: q, code: res.error.code, message: res.error.message })
      } catch (e) {
        if (run !== runRef.current) return
        setState({ kind: 'error', query: q, code: 'unknown', message: e instanceof Error ? e.message : String(e) })
      }
    },
    [api]
  )

  // Starting section: focus the box so typing goes straight in, then report input-ready (task 2.7).
  const { startSection, markInputReady, focusSearchToken, pendingSearch } = app
  useEffect(() => {
    if (startSection !== 'search') return
    inputRef.current?.focus()
    markInputReady()
  }, [startSection, markInputReady])

  // Cmd/Ctrl+K.
  useEffect(() => {
    if (focusSearchToken === 0) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusSearchToken])

  // Re-search from History.
  useEffect(() => {
    if (!pendingSearch) return
    setQuery(pendingSearch.query)
    void search(pendingSearch.query)
  }, [pendingSearch, search])

  // A newly saved key clears a stale key error.
  const keyStatus = app.settings.apiKeyStatus
  useEffect(() => {
    if (keyStatus === 'valid' || keyStatus === 'unchecked') {
      setState((s) => (s.kind === 'error' && (s.code === 'no_api_key' || s.code === 'invalid_api_key') ? { kind: 'idle' } : s))
    }
  }, [keyStatus])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void search(query)
  }

  const playMedia = player.play
  const play = useCallback(
    (r: SearchResult) => playMedia({ media: 'youtube', videoId: r.videoId, title: r.title, thumbnailUrl: r.thumbnailUrl }, { origin: 'search', kind: 'video' }),
    [playMedia]
  )

  const download = useCallback(
    async (r: SearchResult) => {
      setDownloads((d) => ({ ...d, [r.videoId]: 'adding' }))
      try {
        const url = `https://www.youtube.com/watch?v=${r.videoId}`
        const parsed = await api.invoke('links:parse', url)
        const link = parsed.recognised[0] ?? { input: url, kind: 'youtube_video' as const, url, videoId: r.videoId }
        const res = await api.invoke('jobs:addDownloads', [{ link, format: app.settings.defaultFormat, titleHint: r.title }])
        setDownloads((d) => ({ ...d, [r.videoId]: res.added.length ? 'queued' : 'duplicate' }))
      } catch {
        setDownloads((d) => ({ ...d, [r.videoId]: 'failed' }))
      }
    },
    [api, app.settings.defaultFormat]
  )

  const tryAgain = async () => {
    const c = await api.invoke('connectivity:check').catch(() => 'offline' as const)
    if (c === 'online' && state.kind !== 'idle') void search(state.query)
  }

  const goSettings = (
    <button type="button" className="btn btn--primary" onClick={() => app.navigate('settings')}>
      Open Settings
    </button>
  )

  let body
  const offline = app.connectivity === 'offline' || (state.kind === 'error' && state.code === 'offline')
  if (offline) {
    body = (
      <StateMessage
        title="Search needs an internet connection."
        tone="warning"
        testId="search-offline"
        actions={
          <>
            <button type="button" className="btn btn--primary" onClick={() => void tryAgain()}>
              Try again
            </button>
            <button type="button" className="btn" onClick={() => app.navigate('library')}>
              Open Library
            </button>
          </>
        }
      >
        <p>Library, History and Convert work offline.</p>
      </StateMessage>
    )
  } else if ((state.kind === 'error' && state.code === 'no_api_key') || (state.kind === 'idle' && keyStatus === 'missing')) {
    body = (
      <StateMessage title="A YouTube API key is needed to search." testId="search-no-key" actions={goSettings}>
        <p>media-shelf searches with your own YouTube Data API key. To get one:</p>
        <KeyInstructions />
        <p>Paste and Library work without a key.</p>
      </StateMessage>
    )
  } else if ((state.kind === 'error' && state.code === 'invalid_api_key') || (state.kind === 'idle' && keyStatus === 'invalid')) {
    body = (
      <StateMessage title="Your YouTube API key is invalid or no longer allowed." tone="error" role="alert" testId="search-invalid-key" actions={goSettings}>
        <p>Check the key or enter a new one in Settings.</p>
      </StateMessage>
    )
  } else if (state.kind === 'error' && state.code === 'quota_exceeded') {
    body = (
      <StateMessage
        title="You've reached today's YouTube search limit."
        tone="warning"
        testId="search-quota"
        actions={
          <>
            <button type="button" className="btn" onClick={() => app.navigate('paste')}>
              Open Paste
            </button>
            <button type="button" className="btn" onClick={() => app.navigate('library')}>
              Open Library
            </button>
          </>
        }
      >
        <p>The daily search limit resets at midnight Pacific time. Paste and Library still work.</p>
      </StateMessage>
    )
  } else if (state.kind === 'error') {
    body = (
      <StateMessage
        title="Search didn't work."
        tone="error"
        role="alert"
        testId="search-error"
        actions={
          <button type="button" className="btn btn--primary" onClick={() => void search(state.query)}>
            Try again
          </button>
        }
      >
        <p>{state.message}</p>
      </StateMessage>
    )
  } else if (state.kind === 'loading') {
    body = <Loading label="Searching…" />
  } else if (state.kind === 'results' && state.results.length === 0) {
    body = <StateMessage title={`No results for “${state.query}”`} testId="search-empty">
      <p>Try different words.</p>
    </StateMessage>
  } else if (state.kind === 'results') {
    const playingId = player.current?.request.media === 'youtube' ? player.current.request.videoId : null
    body = (
      <ul className="results" aria-label={`Results for ${state.query}`}>
        {state.results.map((r) => (
          <ResultRow key={r.videoId} result={r} playing={r.videoId === playingId} download={downloads[r.videoId]} onPlay={play} onDownload={download} />
        ))}
      </ul>
    )
  } else {
    body = (
      <StateMessage title="Search YouTube" testId="search-idle">
        <p>Type what you're looking for and press Enter.</p>
      </StateMessage>
    )
  }

  return (
    <div className="section-layout">
      <header className="section-header">
        <form className="search-form" role="search" onSubmit={onSubmit}>
          <span className="search-form__icon">
            <IconSearch />
          </span>
          <input
            ref={inputRef}
            className="input search-form__input"
            type="search"
            placeholder={`Search YouTube  (${app.platform === 'darwin' ? '⌘' : 'Ctrl+'}K)`}
            aria-label="Search YouTube"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </form>
      </header>
      <PlayerAnchor section="search" />
      <div className="section-body">{body}</div>
    </div>
  )
}

const DOWNLOAD_LABEL: Record<DownloadState, string> = {
  adding: 'Adding…',
  queued: 'Queued',
  duplicate: 'Already queued',
  failed: "Couldn't add"
}

const ResultRow = memo(function ResultRow({
  result,
  playing,
  download,
  onPlay,
  onDownload
}: {
  result: SearchResult
  playing: boolean
  download: DownloadState | undefined
  onPlay(r: SearchResult): void
  onDownload(r: SearchResult): void
}) {
  const duration = formatDuration(result.durationSec)
  return (
    <li className={`result${playing ? ' result--playing' : ''}`} data-testid="search-result">
      <button type="button" className="result__thumb" onClick={() => onPlay(result)} tabIndex={-1} aria-hidden="true">
        <img src={result.thumbnailUrl} alt="" loading="lazy" decoding="async" width={160} height={90} onError={hideBrokenImage} />
        {duration && <span className="result__duration">{duration}</span>}
      </button>
      <div className="result__meta">
        <div className="result__title" title={result.title}>
          {result.title}
        </div>
        <div className="result__sub">
          <span>{result.channelTitle}</span>
          {duration ? <span aria-label="Duration"> · {duration}</span> : <span> · Live</span>}
          {playing && <span className="tag tag--accent">Playing</span>}
        </div>
      </div>
      <div className="result__actions">
        <button type="button" className="btn" onClick={() => onPlay(result)} aria-label={`Play ${result.title}`}>
          Play
        </button>
        <button
          type="button"
          className={`btn${download === 'queued' || download === 'duplicate' ? ' btn--done' : ''}`}
          onClick={() => onDownload(result)}
          disabled={download === 'adding' || download === 'queued' || download === 'duplicate'}
          aria-label={`${download ? DOWNLOAD_LABEL[download] : 'Download'}: ${result.title}`}
        >
          {download ? DOWNLOAD_LABEL[download] : 'Download'}
        </button>
      </div>
    </li>
  )
})
