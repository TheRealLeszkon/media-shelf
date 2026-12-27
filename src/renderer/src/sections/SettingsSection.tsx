// Settings (tasks 3.3, 2.7): API key with instructions and validation (deferred offline), download folder,
// default formats, conversion output, pause history, bundled tool info with manual yt-dlp update,
// and the latest startup timing.
import { useEffect, useState, type FormEvent } from 'react'
import type { Mp3Bitrate, Mp4MaxHeight, SettingsPatch, StartupMetrics, ToolInfo } from '@shared/types'
import { useApi, useApiEvent } from '../api/client'
import { useApp } from '../state/app'
import { Banner, Loading } from '../components/StateMessage'
import { KeyInstructions } from '../components/KeyInstructions'
import { formatDateTime } from '../lib/format'

type Msg = { tone: 'error' | 'success' | 'neutral' | 'warning'; text: string } | null

const KEY_STATUS_TEXT = {
  missing: 'No key saved. Search is unavailable until you add one.',
  unchecked: 'Key saved. It will be checked when the app is back online.',
  /** Shown instead of `unchecked` while online (validation couldn't run, e.g. YouTube didn't answer). */
  uncheckedOnline: 'Key saved. It hasn’t been checked yet; it will be checked again later.',
  valid: 'Key saved and working.',
  invalid: 'YouTube rejected this key. Search stays unavailable until you save a valid key.'
} as const

export default function SettingsSection() {
  const api = useApi()
  const app = useApp()
  const { settings, setSettings } = app
  const offline = app.connectivity === 'offline'

  const [keyInput, setKeyInput] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyMsg, setKeyMsg] = useState<Msg>(null)
  const [folderMsg, setFolderMsg] = useState<Msg>(null)
  const [generalMsg, setGeneralMsg] = useState<Msg>(null)
  const [tools, setTools] = useState<ToolInfo | null>(null)
  const [toolsError, setToolsError] = useState<string | null>(null)
  const [toolMsg, setToolMsg] = useState<Msg>(null)
  const [checking, setChecking] = useState(false)
  const [metrics, setMetrics] = useState<StartupMetrics | null>(null)

  useEffect(() => {
    let live = true
    api.invoke('tools:getInfo').then(
      (t) => live && setTools(t),
      (e: unknown) => live && setToolsError(e instanceof Error ? e.message : String(e))
    )
    api.invoke('app:getStartupMetrics').then(
      (m) => live && setMetrics(m),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [api])
  useApiEvent('tools:changed', setTools)

  const update = async (patch: SettingsPatch) => {
    try {
      setSettings(await api.invoke('settings:update', patch))
      setGeneralMsg(null)
    } catch (e) {
      setGeneralMsg({ tone: 'error', text: `Couldn't save the setting. ${e instanceof Error ? e.message : ''}`.trim() })
    }
  }

  const saveKey = async (e: FormEvent) => {
    e.preventDefault()
    const key = keyInput.trim()
    if (!key) {
      setKeyMsg({ tone: 'error', text: 'Paste an API key first.' })
      return
    }
    setKeyBusy(true)
    setKeyMsg(null)
    try {
      const r = await api.invoke('settings:setApiKey', key)
      if (r.ok) {
        setSettings(r.value)
        setKeyInput('')
        setKeyMsg(
          r.value.apiKeyStatus === 'unchecked'
            ? // 'unchecked' also comes back online when validation couldn't run (YouTube didn't answer).
              offline
              ? { tone: 'warning', text: "Saved. You're offline, so the key will be checked when the app is back online." }
              : { tone: 'warning', text: 'Saved. Couldn’t check the key right now; it will be checked again later.' }
            : { tone: 'success', text: 'Key saved. YouTube search is ready.' }
        )
      } else {
        setKeyMsg({ tone: 'error', text: r.error.code === 'invalid_api_key' ? 'This key is invalid. YouTube rejected it, so Search stays unavailable.' : r.error.message })
      }
    } catch (err) {
      setKeyMsg({ tone: 'error', text: `Couldn't save the key. ${err instanceof Error ? err.message : ''}`.trim() })
    } finally {
      setKeyBusy(false)
    }
  }

  const clearKey = async () => {
    try {
      setSettings(await api.invoke('settings:clearApiKey'))
      setKeyMsg({ tone: 'neutral', text: 'Key removed.' })
    } catch (err) {
      setKeyMsg({ tone: 'error', text: `Couldn't remove the key. ${err instanceof Error ? err.message : ''}`.trim() })
    }
  }

  const chooseFolder = async () => {
    setFolderMsg(null)
    try {
      const r = await api.invoke('settings:chooseDownloadFolder')
      if (!r.ok) {
        setFolderMsg({ tone: 'error', text: `The app can't write to that folder, so the download folder wasn't changed. ${r.error.message}`.trim() })
      } else if (r.value) {
        setSettings(r.value)
        setFolderMsg({ tone: 'success', text: 'New downloads will be saved here.' })
      }
    } catch (err) {
      setFolderMsg({ tone: 'error', text: `Couldn't open the folder picker. ${err instanceof Error ? err.message : ''}`.trim() })
    }
  }

  const checkUpdate = async () => {
    setChecking(true)
    setToolMsg(null)
    const before = tools?.ytDlpVersion
    try {
      const r = await api.invoke('tools:checkYtDlpUpdate')
      if (!r.ok) {
        setToolMsg({ tone: r.error.code === 'offline' ? 'warning' : 'error', text: r.error.code === 'offline' ? "You're offline. Check again when the app is back online." : r.error.message })
      } else {
        setTools(r.value)
        setToolMsg(r.value.ytDlpVersion !== before ? { tone: 'success', text: `yt-dlp updated to ${r.value.ytDlpVersion}.` } : { tone: 'neutral', text: 'yt-dlp is up to date.' })
      }
    } catch (err) {
      setToolMsg({ tone: 'error', text: `Couldn't check for updates. ${err instanceof Error ? err.message : ''}`.trim() })
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="section-layout">
      <header className="section-header">
        <h1 className="section-title">Settings</h1>
      </header>
      <div className="section-body section-body--padded settings">
        {generalMsg && <Banner tone="error">{generalMsg.text}</Banner>}

        <section className="card" aria-labelledby="set-key">
          <h2 id="set-key" className="card__title">
            YouTube API key
          </h2>
          <p className={`key-status key-status--${settings.apiKeyStatus}`} data-testid="key-status">
            {settings.apiKeyStatus === 'unchecked' && !offline ? KEY_STATUS_TEXT.uncheckedOnline : KEY_STATUS_TEXT[settings.apiKeyStatus]}
          </p>
          <form className="row" onSubmit={saveKey}>
            <input
              className="input grow"
              type="password"
              aria-label="API key"
              placeholder={settings.apiKeyStatus === 'missing' ? 'Paste your API key' : 'Paste a new key to replace it'}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" className="btn btn--primary" disabled={keyBusy}>
              {keyBusy ? (offline ? 'Saving…' : 'Checking…') : 'Save key'}
            </button>
            {settings.apiKeyStatus !== 'missing' && (
              <button type="button" className="btn" onClick={() => void clearKey()}>
                Remove key
              </button>
            )}
          </form>
          {offline && <p className="hint">You're offline. A key you save now will be checked when the app is back online.</p>}
          {keyMsg && <Banner tone={keyMsg.tone}>{keyMsg.text}</Banner>}
          <details className="details" open={settings.apiKeyStatus === 'missing'}>
            <summary>How to get a key</summary>
            <KeyInstructions />
          </details>
        </section>

        <section className="card" aria-labelledby="set-folder">
          <h2 id="set-folder" className="card__title">
            Download folder
          </h2>
          <div className="row">
            <code className="path grow" data-testid="download-folder">
              {settings.downloadFolder}
            </code>
            <button type="button" className="btn" onClick={() => void chooseFolder()}>
              Choose…
            </button>
          </div>
          {folderMsg && <Banner tone={folderMsg.tone}>{folderMsg.text}</Banner>}
        </section>

        <section className="card" aria-labelledby="set-formats">
          <h2 id="set-formats" className="card__title">
            Downloads and conversions
          </h2>
          <div className="form-grid">
            <label htmlFor="set-default-format">Default format</label>
            <select id="set-default-format" className="input select" value={settings.defaultFormat} onChange={(e) => void update({ defaultFormat: e.target.value as 'mp3' | 'mp4' })}>
              <option value="mp3">MP3</option>
              <option value="mp4">MP4</option>
            </select>
            <label htmlFor="set-mp3">MP3 quality</label>
            <select id="set-mp3" className="input select" value={settings.mp3Bitrate} onChange={(e) => void update({ mp3Bitrate: Number(e.target.value) as Mp3Bitrate })}>
              <option value={320}>320 kbps</option>
              <option value={192}>192 kbps</option>
            </select>
            <label htmlFor="set-mp4">MP4 maximum resolution</label>
            <select id="set-mp4" className="input select" value={settings.mp4MaxHeight} onChange={(e) => void update({ mp4MaxHeight: Number(e.target.value) as Mp4MaxHeight })}>
              {[1080, 720, 480, 360].map((h) => (
                <option key={h} value={h}>
                  {h}p
                </option>
              ))}
            </select>
            <label htmlFor="set-conv-out">Save conversions to</label>
            <select id="set-conv-out" className="input select" value={settings.conversionOutput} onChange={(e) => void update({ conversionOutput: e.target.value as 'download_folder' | 'next_to_original' })}>
              <option value="download_folder">Download folder</option>
              <option value="next_to_original">Next to original</option>
            </select>
          </div>
        </section>

        <section className="card" aria-labelledby="set-history">
          <h2 id="set-history" className="card__title">
            History
          </h2>
          <label className="switch-row">
            <input type="checkbox" role="switch" checked={settings.historyPaused} onChange={(e) => void update({ historyPaused: e.target.checked })} />
            Pause history
          </label>
          <p className="hint">While paused, new searches, plays, downloads and conversions aren't recorded.</p>
        </section>

        <section className="card" aria-labelledby="set-tools">
          <h2 id="set-tools" className="card__title">
            Bundled tools
          </h2>
          {toolsError && !tools ? (
            <Banner tone="error">Couldn't read tool versions. {toolsError}</Banner>
          ) : !tools ? (
            <Loading label="Reading tool versions…" />
          ) : (
            <dl className="kv" data-testid="tool-info">
              <dt>yt-dlp</dt>
              <dd>{tools.ytDlpVersion ?? 'Not found'}</dd>
              <dt>ffmpeg</dt>
              <dd>{tools.ffmpegVersion ?? 'Not found'}</dd>
              <dt>yt-dlp last updated</dt>
              <dd>{formatDateTime(tools.ytDlpUpdatedAt)}</dd>
            </dl>
          )}
          <div className="row">
            <button type="button" className="btn" onClick={() => void checkUpdate()} disabled={checking || tools?.updateInProgress}>
              {checking || tools?.updateInProgress ? 'Checking…' : 'Check for yt-dlp update'}
            </button>
          </div>
          {toolMsg && <Banner tone={toolMsg.tone}>{toolMsg.text}</Banner>}
        </section>

        <section className="card" aria-labelledby="set-startup">
          <h2 id="set-startup" className="card__title">
            Startup timing
          </h2>
          <dl className="kv" data-testid="startup-metrics">
            <dt>Launch to window visible</dt>
            <dd>{metrics?.windowVisibleMs != null ? `${Math.round(metrics.windowVisibleMs)} ms` : '—'}</dd>
            <dt>Launch to ready for input</dt>
            <dd>{metrics?.inputReadyMs != null ? `${Math.round(metrics.inputReadyMs)} ms` : '—'}</dd>
          </dl>
          <p className="hint">From the latest start.</p>
        </section>
      </div>
    </div>
  )
}
