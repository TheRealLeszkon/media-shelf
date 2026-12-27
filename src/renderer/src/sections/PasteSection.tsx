// Paste tab (task 8.7): multi-line links, paste shortcut, remembered MP3/MP4 switch, playlist prompt,
// Internet Archive file picker, unrecognised-line and duplicate feedback, offline queuing.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArchiveItemInfo, DownloadRequest, MediaFormat, ParsedLink } from '@shared/types'
import { useApi } from '../api/client'
import { useApp } from '../state/app'
import { Banner } from '../components/StateMessage'
import { Modal } from '../components/ConfirmDialog'
import { isTextField } from '../lib/dom'
import { formatBytes } from '../lib/format'

type Prompt =
  | { kind: 'playlist'; link: ParsedLink; count: number | null; title: string | null; resolve(v: 'video' | 'all' | null): void }
  | { kind: 'archive'; link: ParsedLink; info: ArchiveItemInfo; resolve(v: string[] | null): void }

interface Feedback {
  added: number
  offline: boolean
  /** Playlists / Internet Archive items queued offline: each is one entry that expands once back online. */
  deferred: number
  duplicates: string[]
  unrecognised: string[]
  skipped: string[]
  errors: string[]
}

export default function PasteSection() {
  const api = useApi()
  const app = useApp()
  const [text, setText] = useState('')
  const [format, setFormat] = useState<MediaFormat>(app.settings.defaultFormat)
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const offline = app.connectivity === 'offline'

  // Follow the remembered default when it changes elsewhere (e.g. Settings), unless a batch is in progress.
  const defaultFormat = app.settings.defaultFormat
  useEffect(() => setFormat(defaultFormat), [defaultFormat])

  const appendText = useCallback((t: string) => {
    const clean = t.replace(/\r\n/g, '\n').trim()
    if (!clean) return
    setText((prev) => (!prev.trim() ? clean : `${prev.replace(/\n+$/, '')}\n${clean}`))
  }, [])

  // Cmd/Ctrl+V on the Paste tab with no text field focused adds the clipboard's links to the input.
  const active = app.section === 'paste'
  const { platform } = app
  useEffect(() => {
    if (!active) return
    let handled = false
    const onPaste = (e: ClipboardEvent) => {
      if (isTextField(document.activeElement)) return
      handled = true
      const t = e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || ''
      if (!t) return
      e.preventDefault()
      appendText(t)
    }
    const onKey = (e: KeyboardEvent) => {
      const mod = platform === 'darwin' ? e.metaKey : e.ctrlKey
      if (!mod || e.key.toLowerCase() !== 'v' || isTextField(document.activeElement) || document.querySelector('[role="dialog"]')) return
      handled = false
      // Fallback when no Edit menu turns the shortcut into a paste event.
      setTimeout(() => {
        if (handled || !navigator.clipboard?.readText) return
        navigator.clipboard.readText().then(appendText, () => undefined)
      }, 60)
    }
    document.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKey)
    }
  }, [active, platform, appendText])

  const askPlaylist = (link: ParsedLink, count: number | null, title: string | null) =>
    new Promise<'video' | 'all' | null>((resolve) => setPrompt({ kind: 'playlist', link, count, title, resolve }))
  const askArchive = (link: ParsedLink, info: ArchiveItemInfo) => new Promise<string[] | null>((resolve) => setPrompt({ kind: 'archive', link, info, resolve }))

  const add = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setFailure(null)
    setFeedback(null)
    try {
      const parsed = await api.invoke('links:parse', text)
      const fb: Feedback = { added: 0, offline, deferred: 0, duplicates: [], unrecognised: parsed.unrecognised, skipped: [], errors: [] }
      const requests: DownloadRequest[] = []
      for (const link of parsed.recognised) {
        if (link.kind === 'youtube_playlist' || link.kind === 'youtube_video_in_playlist') {
          let count: number | null = null
          let title: string | null = null
          if (!offline) {
            const info = await api.invoke('links:playlistInfo', link)
            if (info.ok) {
              count = info.value.videoCount
              title = info.value.title
            }
          }
          if (link.kind === 'youtube_playlist') {
            // A bare playlist link means the whole playlist; offline it is expanded once back online.
            requests.push({ link, format, playlistChoice: 'all' })
            if (offline) fb.deferred++
            continue
          }
          // The prompt works offline too (without the video count); "All" is then expanded once back online.
          const choice = await askPlaylist(link, count, title)
          setPrompt(null)
          if (!choice) fb.skipped.push(link.input)
          else {
            requests.push({ link, format, playlistChoice: choice })
            if (offline && choice === 'all') fb.deferred++
          }
        } else if (link.kind === 'archive_item' && offline) {
          // The file list can't be read offline: the suggested files are downloaded once back online.
          requests.push({ link, format })
          fb.deferred++
        } else if (link.kind === 'archive_item') {
          const info = await api.invoke('links:archiveInfo', link, format)
          if (!info.ok) {
            if (info.error.code === 'offline') {
              fb.offline = true
              fb.deferred++
              requests.push({ link, format })
            } else fb.errors.push(`${link.input}: ${info.error.message}`)
            continue
          }
          const files = await askArchive(link, info.value)
          setPrompt(null)
          if (!files) fb.skipped.push(link.input)
          else requests.push({ link, format, archiveFiles: files, titleHint: info.value.title })
        } else {
          requests.push({ link, format })
        }
      }
      if (requests.length) {
        const res = await api.invoke('jobs:addDownloads', requests)
        fb.added = res.added.length
        fb.duplicates = res.duplicates
        // Only Paste's "Add" remembers the format (spec app-settings: Remembered format).
        if (format !== app.settings.defaultFormat) void api.invoke('settings:update', { defaultFormat: format }).catch(() => undefined)
      }
      // Keep only the lines that need attention in the box.
      setText(parsed.unrecognised.join('\n'))
      setFeedback(fb)
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e))
    } finally {
      setPrompt(null)
      setBusy(false)
    }
  }

  return (
    <div className="section-layout">
      <header className="section-header">
        <h1 className="section-title">Paste links</h1>
      </header>
      <div className="section-body section-body--padded">
        {offline && (
          <Banner tone="warning" testId="paste-offline">
            You're offline. Links you add will be queued and will download when the app is back online. Playlists and
            Internet Archive items are split into separate downloads once you're back online; for Internet Archive items
            the suggested files for the chosen format are downloaded.
          </Banner>
        )}
        <label className="field-label" htmlFor="paste-input">
          YouTube or Internet Archive links, one per line
        </label>
        <textarea
          id="paste-input"
          ref={textareaRef}
          className="input textarea"
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'https://youtu.be/…\nhttps://www.youtube.com/watch?v=…&list=…\nhttps://archive.org/details/…'}
          spellCheck={false}
        />
        <div className="paste-actions">
          <div className="segmented" role="radiogroup" aria-label="Format">
            {(['mp3', 'mp4'] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={format === f} className={`segmented__item${format === f ? ' segmented__item--on' : ''}`} onClick={() => setFormat(f)}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          <span className="muted">{format === 'mp3' ? `${app.settings.mp3Bitrate} kbps` : `Up to ${app.settings.mp4MaxHeight}p`}</span>
          <span className="spacer" />
          <button type="button" className="btn btn--primary" onClick={() => void add()} disabled={busy || !text.trim()}>
            {busy ? 'Adding…' : 'Add to queue'}
          </button>
        </div>
        <p className="hint">Tip: press {app.platform === 'darwin' ? '⌘V' : 'Ctrl+V'} anywhere on this tab to paste links. Paste never uses your YouTube API key.</p>

        {busy && !prompt && (
          <p className="muted" role="status">
            Checking links…
          </p>
        )}
        {failure && (
          <Banner tone="error" testId="paste-error">
            Couldn't add the links. {failure}
          </Banner>
        )}
        {feedback && <FeedbackList fb={feedback} onOpenActivity={() => app.navigate('activity')} />}
      </div>

      {prompt?.kind === 'playlist' && (
        <Modal
          title={prompt.count != null ? `Just this video, or all ${prompt.count}?` : 'Just this video, or the whole playlist?'}
          onClose={() => prompt.resolve(null)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => prompt.resolve(null)}>
                Skip
              </button>
              <button type="button" className="btn" onClick={() => prompt.resolve('video')}>
                Just this video
              </button>
              <button type="button" className="btn btn--primary" onClick={() => prompt.resolve('all')}>
                {prompt.count != null ? `All ${prompt.count}` : 'Whole playlist'}
              </button>
            </>
          }
        >
          <p>
            This link points to a video inside {prompt.title ? `the playlist “${prompt.title}”` : 'a playlist'}.
          </p>
          <p className="muted ellipsis">{prompt.link.input}</p>
        </Modal>
      )}
      {prompt?.kind === 'archive' && <ArchivePicker prompt={prompt} format={format} />}
    </div>
  )
}

function FeedbackList({ fb, onOpenActivity }: { fb: Feedback; onOpenActivity(): void }) {
  return (
    <div className="feedback" data-testid="paste-feedback">
      {fb.added > 0 && (
        <Banner
          tone="success"
          actions={
            <button type="button" className="btn btn--small" onClick={onOpenActivity}>
              Open Activity
            </button>
          }
        >
          Added {fb.added} {fb.added === 1 ? 'download' : 'downloads'} to the queue.
          {fb.offline && " They'll start when the app is back online."}
          {fb.deferred > 0 &&
            (fb.deferred === 1
              ? ' The playlist or Internet Archive item will be split into separate downloads once the app is back online.'
              : ' Playlists and Internet Archive items will be split into separate downloads once the app is back online.')}
        </Banner>
      )}
      {fb.duplicates.map((d) => (
        <Banner key={`d-${d}`} tone="neutral">
          Already queued: <span className="ellipsis">{d}</span>
        </Banner>
      ))}
      {fb.unrecognised.map((u) => (
        <Banner key={`u-${u}`} tone="warning">
          “{u}” is not a supported link.
        </Banner>
      ))}
      {fb.skipped.map((s) => (
        <Banner key={`s-${s}`} tone="neutral">
          Skipped: <span className="ellipsis">{s}</span>
        </Banner>
      ))}
      {fb.errors.map((e) => (
        <Banner key={`e-${e}`} tone="error">
          {e}
        </Banner>
      ))}
      {fb.added === 0 && !fb.duplicates.length && !fb.unrecognised.length && !fb.skipped.length && !fb.errors.length && <Banner>Nothing was added.</Banner>}
    </div>
  )
}

function ArchivePicker({ prompt, format }: { prompt: Extract<Prompt, { kind: 'archive' }>; format: MediaFormat }) {
  const { info } = prompt
  const [selected, setSelected] = useState(() => new Set(info.files.filter((f) => f.preselected).map((f) => f.name)))
  const toggle = (name: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(name)) n.delete(name)
      else n.add(name)
      return n
    })
  const fmt = format.toUpperCase()
  return (
    <Modal
      title={`Choose files from “${info.title}”`}
      onClose={() => prompt.resolve(null)}
      labelId="archive-title"
      actions={
        <>
          <button type="button" className="btn" onClick={() => prompt.resolve(null)}>
            Skip
          </button>
          <button type="button" className="btn btn--primary" disabled={selected.size === 0} onClick={() => prompt.resolve([...selected])}>
            Add {selected.size} {selected.size === 1 ? 'file' : 'files'}
          </button>
        </>
      }
    >
      {info.needsConversion && (
        <p className="note" role="note">
          This item has no {fmt} file. The best available file will be downloaded and converted to {fmt}.
        </p>
      )}
      {info.files.length === 0 ? (
        <p className="muted">This item has no audio or video files.</p>
      ) : (
        <ul className="file-picker" aria-label="Files">
          {info.files.map((f) => (
            <li key={f.name}>
              <label className="file-picker__row">
                <input type="checkbox" checked={selected.has(f.name)} onChange={() => toggle(f.name)} />
                <span className="file-picker__name ellipsis">{f.name}</span>
                <span className="muted">{f.format}</span>
                <span className="muted">{formatBytes(f.sizeBytes)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
