// Convert (task 9.2): drag and drop or picker, probe, unsupported-file rejection, preset choice with
// per-file availability, and download-folder vs next-to-original output. Works fully offline.
import { useState, type DragEvent } from 'react'
import type { ConversionOutput, ConversionPreset, ProbeResult } from '@shared/types'
import { useApi } from '../api/client'
import { useApp } from '../state/app'
import { Banner, Loading } from '../components/StateMessage'
import { IconClose, IconFile } from '../components/Icons'
import { PRESET_HINT, PRESET_LABEL, PRESETS } from '../lib/labels'
import { formatBytes, formatDuration } from '../lib/format'

export default function ConvertSection() {
  const api = useApi()
  const app = useApp()
  const [files, setFiles] = useState<ProbeResult[]>([])
  const [rejected, setRejected] = useState<string[]>([])
  const [probing, setProbing] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [preset, setPreset] = useState<ConversionPreset>('mp3_320')
  const [output, setOutput] = useState<ConversionOutput>(app.settings.conversionOutput)
  const [queued, setQueued] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const addPaths = async (paths: string[]) => {
    const fresh = [...new Set(paths.filter(Boolean))].filter((p) => !files.some((f) => f.path === p))
    if (!fresh.length) return
    setProbing(true)
    setError(null)
    setQueued(null)
    try {
      const results = await api.invoke('convert:probe', fresh)
      const ok = results.filter((r) => !r.error && (r.hasAudio || r.hasVideo))
      const bad = results.filter((r) => r.error || !(r.hasAudio || r.hasVideo))
      setFiles((prev) => [...prev, ...ok.filter((r) => !prev.some((p) => p.path === r.path))])
      setRejected(
        bad.map((r) =>
          !r.error || r.error.code === 'unsupported_file'
            ? `“${r.name}” can't be converted because it has no readable audio or video.`
            : `“${r.name}” can't be converted: ${r.error.message}`
        )
      )
    } catch (e) {
      setError(`Couldn't read the files. ${e instanceof Error ? e.message : ''}`.trim())
    } finally {
      setProbing(false)
    }
  }

  const pick = async () => {
    try {
      const paths = await api.invoke('convert:pickFiles')
      if (paths.length) await addPaths(paths)
    } catch (e) {
      setError(`Couldn't open the file picker. ${e instanceof Error ? e.message : ''}`.trim())
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const dropped = Array.from(e.dataTransfer?.files ?? [])
    const paths = dropped.map((f) => {
      try {
        return api.getPathForFile(f)
      } catch {
        return ''
      }
    })
    void addPaths(paths)
  }

  const chooseOutput = (o: ConversionOutput) => {
    setOutput(o)
    if (o !== app.settings.conversionOutput) void api.invoke('settings:update', { conversionOutput: o }).catch(() => undefined)
  }

  const convertible = files.filter((f) => f.availablePresets.includes(preset))
  const convert = async () => {
    if (!convertible.length) return
    setError(null)
    try {
      const jobs = await api.invoke(
        'jobs:addConversions',
        convertible.map((f) => ({ inputPath: f.path, preset, output }))
      )
      setQueued(jobs.length)
      setFiles((prev) => prev.filter((f) => !convertible.includes(f)))
      setRejected([])
    } catch (e) {
      setError(`Couldn't start the conversion. ${e instanceof Error ? e.message : ''}`.trim())
    }
  }

  return (
    <div className="section-layout">
      <header className="section-header">
        <h1 className="section-title">Convert files</h1>
      </header>
      <div className="section-body section-body--padded">
        {app.connectivity === 'offline' && <Banner testId="convert-offline">You're offline. Conversion works without an internet connection.</Banner>}
        <div
          className={`dropzone${dragging ? ' dropzone--over' : ''}`}
          data-testid="dropzone"
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <IconFile />
          <p>{files.length ? 'Drop more files here' : 'Drop audio or video files here'}</p>
          <button type="button" className="btn" onClick={() => void pick()}>
            Choose files…
          </button>
          <p className="muted">Originals are never changed.</p>
        </div>

        {probing && <Loading label="Reading files…" />}
        {error && <Banner tone="error">{error}</Banner>}
        {rejected.map((r) => (
          <Banner key={r} tone="error" testId="convert-rejected">
            {r}
          </Banner>
        ))}
        {queued != null && (
          <Banner
            tone="success"
            actions={
              <button type="button" className="btn btn--small" onClick={() => app.navigate('activity')}>
                Open Activity
              </button>
            }
          >
            Added {queued} {queued === 1 ? 'conversion' : 'conversions'} to Activity.
          </Banner>
        )}

        {files.length > 0 && (
          <>
            <ul className="convert-files" aria-label="Files to convert">
              {files.map((f) => {
                const available = f.availablePresets.includes(preset)
                return (
                  <li key={f.path} className={`convert-file${available ? '' : ' convert-file--unavailable'}`}>
                    <div className="convert-file__main">
                      <span className="convert-file__name ellipsis" title={f.path}>
                        {f.name}
                      </span>
                      <span className="muted">
                        {formatBytes(f.sizeBytes)}
                        {f.durationSec != null && ` · ${formatDuration(f.durationSec)}`}
                        {f.hasVideo ? (f.height ? ` · ${f.height}p video` : ' · video') : ' · audio only'}
                      </span>
                    </div>
                    {!available && <span className="tag tag--warning">{PRESET_LABEL[preset]} isn't available for this file</span>}
                    <button type="button" className="icon-btn" aria-label={`Remove ${f.name}`} onClick={() => setFiles((p) => p.filter((x) => x.path !== f.path))}>
                      <IconClose />
                    </button>
                  </li>
                )
              })}
            </ul>

            <fieldset className="fieldset">
              <legend>Preset</legend>
              <div className="preset-grid">
                {PRESETS.map((p) => {
                  const usable = files.some((f) => f.availablePresets.includes(p))
                  return (
                    <label key={p} className={`preset${preset === p ? ' preset--on' : ''}${usable ? '' : ' preset--unavailable'}`}>
                      <input type="radio" name="preset" value={p} checked={preset === p} onChange={() => setPreset(p)} />
                      <span className="preset__label">{PRESET_LABEL[p]}</span>
                      <span className="preset__hint">{usable ? PRESET_HINT[p] : 'Unavailable for these files'}</span>
                    </label>
                  )
                })}
              </div>
            </fieldset>

            <fieldset className="fieldset">
              <legend>Save to</legend>
              <label className="radio-row">
                <input type="radio" name="output" checked={output === 'download_folder'} onChange={() => chooseOutput('download_folder')} />
                Download folder <span className="muted ellipsis">{app.settings.downloadFolder}</span>
              </label>
              <label className="radio-row">
                <input type="radio" name="output" checked={output === 'next_to_original'} onChange={() => chooseOutput('next_to_original')} />
                Next to original
              </label>
              <p className="hint">Existing files are never overwritten; a number is added to the name instead.</p>
            </fieldset>

            <div className="paste-actions">
              <span className="spacer" />
              <button type="button" className="btn btn--primary" disabled={!convertible.length} onClick={() => void convert()}>
                Convert {convertible.length} {convertible.length === 1 ? 'file' : 'files'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
