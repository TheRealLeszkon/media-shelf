// Library (tasks 10.1–10.3): virtualized list over a paged query, text search, Audio/Video filter, sorting,
// Play / Show in Finder|Explorer / Delete file (confirmed), and Missing rows with Locate… and Remove.
// Missing checks only run for rows on screen, debounced, so opening and scrolling stay fast.
import { useCallback, useEffect, useRef, useState } from 'react'
import { mediaUrl, type LibraryItem, type LibrarySort, type MediaKind } from '@shared/types'
import { useApi, useApiEvent } from '../api/client'
import { useApp } from '../state/app'
import { PlayerAnchor, usePlayer } from '../player/Player'
import { VirtualList } from '../components/VirtualList'
import { Banner, Loading, StateMessage } from '../components/StateMessage'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { IconMusic, IconSearch } from '../components/Icons'
import { usePagedQuery } from '../lib/usePagedQuery'
import { useDebounced } from '../lib/useDebounced'
import { formatBytes, formatDate } from '../lib/format'
import { SOURCE_LABEL, showInFolderLabel, trashName } from '../lib/labels'
import { hideBrokenImage } from '../lib/dom'

export const LIBRARY_ROW_HEIGHT = 64
const MISSING_CHECK_DELAY = 150

const SORTS: Array<{ id: LibrarySort; label: string }> = [
  { id: 'date_desc', label: 'Newest first' },
  { id: 'date_asc', label: 'Oldest first' },
  { id: 'title_asc', label: 'Title' },
  { id: 'size_desc', label: 'Largest first' }
]

export default function LibrarySection() {
  const api = useApi()
  const app = useApp()
  const player = usePlayer()
  const [text, setText] = useState('')
  const query = useDebounced(text.trim(), 120)
  const [kind, setKind] = useState<MediaKind | 'all'>('all')
  const [sort, setSort] = useState<LibrarySort>('date_desc')
  const [missing, setMissing] = useState<Record<string, boolean>>({})
  const [confirmDelete, setConfirmDelete] = useState<LibraryItem | null>(null)
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null)
  const [range, setRange] = useState<[number, number]>([0, 0])
  const checkedRef = useRef(new Set<string>())

  const paged = usePagedQuery<LibraryItem>(
    (offset, limit) => api.invoke('library:query', { text: query || undefined, kind, sort, offset, limit }),
    [api, query, kind, sort]
  )
  const { reload, ensureRange, getItem } = paged

  useApiEvent('library:changed', () => {
    checkedRef.current.clear()
    reload()
  })

  const { startSection, markInputReady } = app
  useEffect(() => {
    if (startSection === 'library') markInputReady()
  }, [startSection, markInputReady])

  const onRangeChange = useCallback(
    (start: number, end: number) => {
      ensureRange(start, end)
      setRange((r) => (r[0] === start && r[1] === end ? r : [start, end]))
    },
    [ensureRange]
  )

  // Check rows on screen for missing files (only ones not checked yet in this view).
  const sig = `${getItem(range[0])?.id ?? ''}|${getItem(Math.max(range[0], range[1] - 1))?.id ?? ''}|${paged.total ?? ''}`
  useEffect(() => {
    if (app.section !== 'library') return
    const t = setTimeout(() => {
      const ids: string[] = []
      for (let i = range[0]; i < range[1]; i++) {
        const item = getItem(i)
        if (item && !checkedRef.current.has(item.id)) ids.push(item.id)
      }
      if (!ids.length) return
      ids.forEach((id) => checkedRef.current.add(id))
      api.invoke('library:checkMissing', ids).then(
        (res) => setMissing((m) => ({ ...m, ...Object.fromEntries(res.map((r) => [r.id, r.missing])) })),
        () => ids.forEach((id) => checkedRef.current.delete(id))
      )
    }, MISSING_CHECK_DELAY)
    return () => clearTimeout(t)
  }, [api, app.section, range, sig, getItem])

  const isMissing = (item: LibraryItem) => missing[item.id] ?? item.missing

  const play = (item: LibraryItem) =>
    player.play(
      { media: 'local', libraryItemId: item.id, title: item.title },
      { origin: 'library', kind: item.kind, poster: item.thumbnailId ? mediaUrl('thumb', item.thumbnailId) : undefined }
    )

  const showInFolder = async (item: LibraryItem) => {
    const r = await api.invoke('library:showInFolder', item.id).catch(() => null)
    if (r && !r.ok) {
      if (r.error.code === 'file_missing') setMissing((m) => ({ ...m, [item.id]: true }))
      setNotice({ tone: 'error', text: r.error.message })
    }
  }

  const doDelete = async (item: LibraryItem) => {
    setConfirmDelete(null)
    try {
      const r = await api.invoke('library:deleteFile', item.id)
      if (!r.ok) {
        if (r.error.code === 'file_missing') setMissing((m) => ({ ...m, [item.id]: true }))
        setNotice({ tone: 'error', text: r.error.message })
        return
      }
      if (player.current?.request.media === 'local' && player.current.request.libraryItemId === item.id) player.close()
      setNotice({ tone: 'success', text: `Moved “${item.title}” to the ${trashName(app.platform)}.` })
      reload()
    } catch (e) {
      setNotice({ tone: 'error', text: `Couldn't delete the file. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const locate = async (item: LibraryItem) => {
    try {
      const r = await api.invoke('library:locate', item.id)
      if (!r.ok) {
        setNotice({ tone: 'error', text: r.error.message })
        return
      }
      if (!r.value) return // cancelled
      setMissing((m) => ({ ...m, [item.id]: r.value!.missing }))
      setNotice({ tone: 'success', text: `Found “${item.title}”.` })
      reload()
    } catch (e) {
      setNotice({ tone: 'error', text: `Couldn't update the location. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const remove = async (item: LibraryItem) => {
    try {
      await api.invoke('library:remove', item.id)
      setNotice({ tone: 'success', text: `Removed “${item.title}” from the Library. The file wasn't touched.` })
      reload()
    } catch (e) {
      setNotice({ tone: 'error', text: `Couldn't remove the entry. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const filtered = !!query || kind !== 'all'
  const playingId = player.current?.request.media === 'local' ? player.current.request.libraryItemId : null

  let body
  if (paged.error && paged.total == null) {
    body = (
      <StateMessage
        title="Couldn't load the Library."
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
    body = <Loading label="Loading Library…" />
  } else if (paged.total === 0 && !filtered) {
    body = (
      <StateMessage
        title="Your Library is empty."
        testId="library-empty"
        actions={
          <>
            <button type="button" className="btn" onClick={() => app.navigate('search')}>
              Go to Search
            </button>
            <button type="button" className="btn" onClick={() => app.navigate('paste')}>
              Go to Paste
            </button>
          </>
        }
      >
        <p>Files you download or convert will appear here.</p>
      </StateMessage>
    )
  } else if (paged.total === 0) {
    body = (
      <StateMessage title={query ? `No ${kind === 'all' ? 'files' : `${kind} files`} match “${query}”.` : `No ${kind} files.`} testId="library-no-match">
        <p>Try a different search or filter.</p>
      </StateMessage>
    )
  } else {
    const total = paged.total
    body = (
      <VirtualList
        className="library-list"
        ariaLabel="Library"
        itemCount={total}
        itemHeight={LIBRARY_ROW_HEIGHT}
        resetKey={`${query}|${kind}|${sort}`}
        onRangeChange={onRangeChange}
        getKey={(i) => getItem(i)?.id ?? `p-${i}`}
        renderItem={(i) => {
          const item = getItem(i)
          if (!item) return <div className="lib-row lib-row--placeholder" aria-busy="true" />
          return (
            <LibraryRow
              item={item}
              missing={isMissing(item)}
              playing={item.id === playingId}
              folderLabel={showInFolderLabel(app.platform)}
              onPlay={play}
              onShow={showInFolder}
              onDelete={setConfirmDelete}
              onLocate={locate}
              onRemove={remove}
            />
          )
        }}
      />
    )
  }

  return (
    <div className="section-layout">
      <header className="section-header section-header--toolbar">
        <h1 className="section-title">Library</h1>
        <div className="search-form search-form--compact">
          <span className="search-form__icon">
            <IconSearch />
          </span>
          <input className="input search-form__input" type="search" placeholder="Search Library" aria-label="Search Library" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="segmented" role="radiogroup" aria-label="Kind">
          {(['all', 'audio', 'video'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={`segmented__item${kind === k ? ' segmented__item--on' : ''}`} onClick={() => setKind(k)}>
              {k === 'all' ? 'All' : k === 'audio' ? 'Audio' : 'Video'}
            </button>
          ))}
        </div>
        <select className="input select" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </header>
      <PlayerAnchor section="library" />
      {notice && (
        <div className="section-notices">
          <Banner tone={notice.tone} actions={<button type="button" className="btn btn--small" onClick={() => setNotice(null)}>Dismiss</button>}>
            {notice.text}
          </Banner>
        </div>
      )}
      <div className="section-body section-body--list">{body}</div>
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete “${confirmDelete.title}”?`}
          confirmLabel="Delete file"
          destructive
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void doDelete(confirmDelete)}
        >
          <p>
            The file will be moved to the {trashName(app.platform)} and removed from the Library. History is not affected.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function LibraryRow({
  item,
  missing,
  playing,
  folderLabel,
  onPlay,
  onShow,
  onDelete,
  onLocate,
  onRemove
}: {
  item: LibraryItem
  missing: boolean
  playing: boolean
  folderLabel: string
  onPlay(i: LibraryItem): void
  onShow(i: LibraryItem): void
  onDelete(i: LibraryItem): void
  onLocate(i: LibraryItem): void
  onRemove(i: LibraryItem): void
}) {
  return (
    <div className={`lib-row${missing ? ' lib-row--missing' : ''}${playing ? ' lib-row--playing' : ''}`} data-testid="library-row" data-id={item.id}>
      <button type="button" className="lib-row__thumb" onClick={() => !missing && onPlay(item)} tabIndex={-1} aria-hidden="true">
        {item.thumbnailId ? <img src={mediaUrl('thumb', item.thumbnailId)} alt="" loading="lazy" decoding="async" width={48} height={48} onError={hideBrokenImage} /> : <IconMusic />}
      </button>
      <div className="lib-row__main">
        <div className="lib-row__title ellipsis" title={item.path}>
          {item.title}
          {missing && <span className="tag tag--warning">Missing</span>}
          {playing && <span className="tag tag--accent">Playing</span>}
        </div>
        <div className="lib-row__meta">
          <span>{item.format.toUpperCase()}</span>
          <span>{formatBytes(item.sizeBytes)}</span>
          <span>{formatDate(item.createdAt)}</span>
          <span>{SOURCE_LABEL[item.source]}</span>
        </div>
      </div>
      <div className="lib-row__actions">
        {missing ? (
          <>
            <button type="button" className="btn btn--small" onClick={() => onLocate(item)}>
              Locate…
            </button>
            <button type="button" className="btn btn--small" onClick={() => onRemove(item)}>
              Remove from library
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--small" onClick={() => onPlay(item)} aria-label={`Play ${item.title}`}>
              Play
            </button>
            <button type="button" className="btn btn--small btn--ghost" onClick={() => onShow(item)}>
              {folderLabel}
            </button>
            <button type="button" className="btn btn--small btn--ghost btn--danger-text" onClick={() => onDelete(item)}>
              Delete file
            </button>
          </>
        )}
      </div>
    </div>
  )
}
