// History (task 11.2): virtualized timeline grouped by day, type filter, text search, repeat actions
// (re-search, replay, Retry), delete entry, Clear all with confirmation, and the paused notice.
import { useCallback, useState } from 'react'
import { mediaUrl, type HistoryEntry, type HistoryType } from '@shared/types'
import { useApi, useApiEvent } from '../api/client'
import { useApp } from '../state/app'
import { usePlayer } from '../player/Player'
import { VirtualList } from '../components/VirtualList'
import { Banner, Loading, StateMessage } from '../components/StateMessage'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { IconClose, IconHistory, IconSearch, IconWarning } from '../components/Icons'
import { usePagedQuery } from '../lib/usePagedQuery'
import { useDebounced } from '../lib/useDebounced'
import { dayKey, dayLabel, formatTime } from '../lib/format'
import { PRESET_LABEL } from '../lib/labels'
import { hideBrokenImage } from '../lib/dom'

export const HISTORY_ROW_HEIGHT = 56

const FILTERS: Array<{ id: HistoryType | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'search', label: 'Searches' },
  { id: 'play', label: 'Plays' },
  { id: 'download', label: 'Downloads' },
  { id: 'conversion', label: 'Conversions' },
  { id: 'failure', label: 'Failed' }
]

export function describeEntry(e: HistoryEntry): string {
  const p = e.payload
  switch (p.type) {
    case 'search':
      return `Searched “${p.query}”`
    case 'play':
      return `Played ${p.title}`
    case 'download':
      return `Downloaded ${p.title} (${p.format.toUpperCase()})`
    case 'conversion':
      return `Converted ${p.title} (${PRESET_LABEL[p.preset]})`
    case 'failure':
      return `${p.jobKind === 'download' ? "Couldn't download" : "Couldn't convert"} ${p.title}`
  }
}

export default function HistorySection() {
  const api = useApi()
  const app = useApp()
  const player = usePlayer()
  const [text, setText] = useState('')
  const query = useDebounced(text.trim(), 120)
  const [type, setType] = useState<HistoryType | 'all'>('all')
  const [confirmClear, setConfirmClear] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'error' | 'success' | 'neutral'; text: string } | null>(null)
  const paused = app.settings.historyPaused

  const paged = usePagedQuery<HistoryEntry>((offset, limit) => api.invoke('history:query', { text: query || undefined, type, offset, limit }), [api, query, type])
  const { reload, ensureRange, getItem } = paged
  useApiEvent('history:changed', reload)

  const setPaused = async (value: boolean) => {
    try {
      app.setSettings(await api.invoke('settings:update', { historyPaused: value }))
    } catch (e) {
      setNotice({ tone: 'error', text: `Couldn't change the setting. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const clearAll = async () => {
    setConfirmClear(false)
    try {
      await api.invoke('history:clearAll')
      setNotice({ tone: 'success', text: 'History cleared. Your Library files were not touched.' })
      reload()
    } catch (e) {
      setNotice({ tone: 'error', text: `Couldn't clear History. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const remove = useCallback(
    (id: string) =>
      void api.invoke('history:delete', id).then(reload, (e: unknown) => setNotice({ tone: 'error', text: `Couldn't delete the entry. ${String(e)}` })),
    [api, reload]
  )

  const { runSearch } = app
  const playMedia = player.play
  const repeat = useCallback(
    (e: HistoryEntry) => {
      const p = e.payload
      if (p.type === 'search') runSearch(p.query)
      else if (p.type === 'play') {
        if (p.media === 'youtube') playMedia({ media: 'youtube', videoId: p.videoId, title: p.title, thumbnailUrl: p.thumbnailUrl }, { origin: 'search', kind: 'video' })
        else playMedia({ media: 'local', libraryItemId: p.libraryItemId, title: p.title }, { origin: 'library', poster: e.thumbnailId ? mediaUrl('thumb', e.thumbnailId) : undefined })
      }
    },
    [runSearch, playMedia]
  )

  const retry = useCallback(
    async (e: HistoryEntry) => {
      const p = e.payload
      if (p.type !== 'failure') return
      try {
        if ('download' in p.retry) {
          const res = await api.invoke('jobs:addDownloads', [p.retry.download])
          setNotice(res.added.length ? { tone: 'success', text: `Queued “${p.title}” again.` } : { tone: 'neutral', text: `“${p.title}” is already queued.` })
        } else {
          await api.invoke('jobs:addConversions', [p.retry.conversion])
          setNotice({ tone: 'success', text: `Queued “${p.title}” again.` })
        }
      } catch (err) {
        setNotice({ tone: 'error', text: `Couldn't retry. ${err instanceof Error ? err.message : ''}`.trim() })
      }
    },
    [api]
  )

  const filtered = !!query || type !== 'all'
  let body
  if (paged.error && paged.total == null) {
    body = (
      <StateMessage
        title="Couldn't load History."
        tone="error"
        role="alert"
        actions={
          <button type="button" className="btn btn--primary" onClick={reload}>
            Try again
          </button>
        }
      >
        <p>{paged.error}</p>
      </StateMessage>
    )
  } else if (paged.total == null) {
    body = <Loading label="Loading History…" />
  } else if (paged.total === 0) {
    body = filtered ? (
      <StateMessage title={query ? `Nothing in History matches “${query}”.` : 'No entries of this type.'} testId="history-no-match" />
    ) : (
      <StateMessage title="No history yet." testId="history-empty">
        <p>Searches, plays, downloads and conversions will appear here.</p>
      </StateMessage>
    )
  } else {
    body = (
      <VirtualList
        className="history-list"
        ariaLabel="History"
        itemCount={paged.total}
        itemHeight={HISTORY_ROW_HEIGHT}
        resetKey={`${query}|${type}`}
        onRangeChange={ensureRange}
        getKey={(i) => getItem(i)?.id ?? `p-${i}`}
        renderSticky={(i) => {
          // Only needed mid-group: a group's first row already shows its day.
          const e = getItem(i)
          const prev = i > 0 ? getItem(i - 1) : undefined
          if (!e || !prev || dayKey(prev.createdAt) !== dayKey(e.createdAt)) return null
          return <div className="day-sticky">{dayLabel(e.createdAt)}</div>
        }}
        renderItem={(i) => {
          const e = getItem(i)
          if (!e) return <div className="hist-row hist-row--placeholder" aria-busy="true" />
          const prev = i > 0 ? getItem(i - 1) : undefined
          const groupStart = !prev || dayKey(prev.createdAt) !== dayKey(e.createdAt)
          return <HistoryRow entry={e} groupStart={groupStart} onRepeat={repeat} onRetry={retry} onDelete={remove} />
        }}
      />
    )
  }

  return (
    <div className="section-layout">
      <header className="section-header section-header--toolbar">
        <h1 className="section-title">History</h1>
        <div className="search-form search-form--compact">
          <span className="search-form__icon">
            <IconSearch />
          </span>
          <input className="input search-form__input" type="search" placeholder="Search History" aria-label="Search History" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <select className="input select" aria-label="Type" value={type} onChange={(e) => setType(e.target.value as HistoryType | 'all')}>
          {FILTERS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => void setPaused(!paused)}>
          {paused ? 'Resume history' : 'Pause history'}
        </button>
        <button type="button" className="btn btn--danger-text" onClick={() => setConfirmClear(true)} disabled={paged.total === 0 && !filtered}>
          Clear all
        </button>
      </header>
      <div className="section-notices">
        {paused && (
          <Banner
            tone="warning"
            testId="history-paused"
            actions={
              <button type="button" className="btn btn--small" onClick={() => void setPaused(false)}>
                Resume
              </button>
            }
          >
            History paused. New searches, plays, downloads and conversions aren't being recorded.
          </Banner>
        )}
        {notice && (
          <Banner tone={notice.tone} actions={<button type="button" className="btn btn--small" onClick={() => setNotice(null)}>Dismiss</button>}>
            {notice.text}
          </Banner>
        )}
      </div>
      <div className="section-body section-body--list">{body}</div>
      {confirmClear && (
        <ConfirmDialog title="Clear all history?" confirmLabel="Clear all" destructive onCancel={() => setConfirmClear(false)} onConfirm={() => void clearAll()}>
          <p>Every History entry will be removed. Files in your Library are not affected.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function HistoryRow({
  entry,
  groupStart,
  onRepeat,
  onRetry,
  onDelete
}: {
  entry: HistoryEntry
  groupStart: boolean
  onRepeat(e: HistoryEntry): void
  onRetry(e: HistoryEntry): void
  onDelete(id: string): void
}) {
  const p = entry.payload
  const text = describeEntry(entry)
  const repeatable = p.type === 'search' || p.type === 'play'
  return (
    <div className={`hist-row hist-row--${p.type}${groupStart ? ' hist-row--group-start' : ''}`} data-testid="history-row" data-type={p.type}>
      <div className="hist-row__day">{groupStart ? <span data-testid="day-label">{dayLabel(entry.createdAt)}</span> : null}</div>
      <div className="hist-row__thumb" aria-hidden="true">
        {entry.thumbnailId ? <img src={mediaUrl('thumb', entry.thumbnailId)} alt="" loading="lazy" decoding="async" width={40} height={40} onError={hideBrokenImage} /> : p.type === 'failure' ? <IconWarning /> : p.type === 'search' ? <IconSearch /> : <IconHistory />}
      </div>
      <div className="hist-row__main">
        {repeatable ? (
          <button type="button" className="link-btn ellipsis" onClick={() => onRepeat(entry)} title={p.type === 'search' ? 'Search again' : 'Play again'}>
            {text}
          </button>
        ) : (
          <span className="ellipsis">{text}</span>
        )}
        <span className="hist-row__sub">
          {formatTime(entry.createdAt)}
          {p.type === 'failure' && <span className="hist-row__error"> · {p.error.message}</span>}
        </span>
      </div>
      <div className="hist-row__actions">
        {p.type === 'failure' && (
          <button type="button" className="btn btn--small" onClick={() => onRetry(entry)} aria-label={`Retry ${p.title}`}>
            Retry
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => onDelete(entry.id)} aria-label={`Delete entry: ${text}`} title="Delete entry">
          <IconClose />
        </button>
      </div>
    </div>
  )
}
