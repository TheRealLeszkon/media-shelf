// Activity (task 7.3): the shared queue with progress, speed and time left, Cancel/Retry/Clear finished,
// and every job state including waiting for connection and paused. Rows are memoised so the ~4/s
// jobs:changed updates only re-render rows whose job object changed.
import { memo, useCallback, useEffect, useState } from 'react'
import type { Job } from '@shared/types'
import { useApi, useApiEvent } from '../api/client'
import { useApp } from '../state/app'
import { Banner, Loading, StateMessage } from '../components/StateMessage'
import { JOB_STATE_LABEL, PRESET_LABEL } from '../lib/labels'
import { formatEta, formatSpeed } from '../lib/format'

const FINISHED = new Set<Job['state']>(['completed', 'failed', 'cancelled'])
const CANCELLABLE = new Set<Job['state']>(['waiting', 'waiting_for_connection', 'running', 'paused'])

export default function ActivitySection() {
  const api = useApi()
  const app = useApp()
  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setError(null)
    api.invoke('jobs:list').then(
      (list) => live && setJobs(list),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [api, attempt])

  useApiEvent('jobs:changed', (list) => {
    setJobs(list)
    setError(null)
  })

  const cancel = useCallback((id: string) => void api.invoke('jobs:cancel', id).catch((e: unknown) => setActionError(`Couldn't cancel: ${String(e)}`)), [api])
  const retry = useCallback(
    (id: string) =>
      void api.invoke('jobs:retry', id).then(
        (r) => !r.ok && setActionError(r.error.message),
        (e: unknown) => setActionError(`Couldn't retry: ${String(e)}`)
      ),
    [api]
  )
  const clearFinished = () => void api.invoke('jobs:clearFinished').catch((e: unknown) => setActionError(`Couldn't clear: ${String(e)}`))

  const sorted = jobs ? [...jobs].sort((a, b) => a.createdAt - b.createdAt) : []
  const finishedCount = sorted.filter((j) => FINISHED.has(j.state)).length

  let body
  if (error && !jobs) {
    body = (
      <StateMessage
        title="Couldn't load the queue."
        tone="error"
        role="alert"
        actions={
          <button type="button" className="btn btn--primary" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        }
      >
        <p>{error}</p>
      </StateMessage>
    )
  } else if (!jobs) {
    body = <Loading label="Loading queue…" />
  } else if (!sorted.length) {
    body = (
      <StateMessage
        title="Nothing in the queue."
        testId="activity-empty"
        actions={
          <>
            <button type="button" className="btn" onClick={() => app.navigate('paste')}>
              Paste links
            </button>
            <button type="button" className="btn" onClick={() => app.navigate('convert')}>
              Convert files
            </button>
          </>
        }
      >
        <p>Downloads and conversions you start will show up here.</p>
      </StateMessage>
    )
  } else {
    body = (
      <ul className="jobs" aria-label="Queue">
        {sorted.map((j) => (
          <JobRow key={j.id} job={j} onCancel={cancel} onRetry={retry} />
        ))}
      </ul>
    )
  }

  return (
    <div className="section-layout">
      <header className="section-header">
        <h1 className="section-title">Activity</h1>
        <span className="spacer" />
        <button type="button" className="btn" onClick={clearFinished} disabled={finishedCount === 0}>
          Clear finished
        </button>
      </header>
      <div className="section-body section-body--padded">
        {app.connectivity === 'offline' && (
          <Banner tone="warning" testId="activity-offline">
            You're offline. Downloads are paused and will resume automatically when the app is back online. Conversions keep running.
          </Banner>
        )}
        {actionError && (
          <Banner tone="error" actions={<button type="button" className="btn btn--small" onClick={() => setActionError(null)}>Dismiss</button>}>
            {actionError}
          </Banner>
        )}
        {body}
      </div>
    </div>
  )
}

const JobRow = memo(function JobRow({ job, onCancel, onRetry }: { job: Job; onCancel(id: string): void; onRetry(id: string): void }) {
  const kind = job.kind === 'download' ? 'Download' : 'Conversion'
  const format = job.preset ? PRESET_LABEL[job.preset] : job.format.toUpperCase()
  const pct = job.progress.percent
  const running = job.state === 'running'
  return (
    <li className={`job job--${job.state}`} data-testid="job-row" data-state={job.state}>
      <div className="job__main">
        <div className="job__title ellipsis" title={job.title}>
          {job.title}
        </div>
        <div className="job__meta">
          <span>{kind}</span>
          <span>{format}</span>
          <span className={`job__state job__state--${job.state}`}>{JOB_STATE_LABEL[job.state]}</span>
          {running && pct != null && <span>{Math.round(pct)}%</span>}
          {running && job.kind === 'download' && job.progress.speedBps != null && <span>{formatSpeed(job.progress.speedBps)}</span>}
          {running && job.kind === 'download' && job.progress.etaSec != null && <span>{formatEta(job.progress.etaSec)}</span>}
        </div>
        {(running || job.state === 'paused') && (
          <div className="progress" role="progressbar" aria-label={`${job.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
            <div className={`progress__bar${pct == null ? ' progress__bar--indeterminate' : ''}`} style={pct == null ? undefined : { transform: `scaleX(${Math.min(100, Math.max(0, pct)) / 100})` }} />
          </div>
        )}
        {job.state === 'waiting_for_connection' && <div className="job__note">Will start when the app is back online.</div>}
        {job.state === 'paused' && <div className="job__note">Paused while offline. Resumes automatically.</div>}
        {job.state === 'failed' && job.error && (
          <div className="job__error" role="alert">
            {job.error.message}
            {job.error.code === 'folder_not_writable' && job.kind === 'conversion' && ' Try saving to the download folder instead.'}
          </div>
        )}
      </div>
      <div className="job__actions">
        {CANCELLABLE.has(job.state) && (
          <button type="button" className="btn btn--small" onClick={() => onCancel(job.id)} aria-label={`Cancel ${job.title}`}>
            Cancel
          </button>
        )}
        {(job.state === 'failed' || job.state === 'cancelled') && (
          <button type="button" className="btn btn--small" onClick={() => onRetry(job.id)} aria-label={`Retry ${job.title}`}>
            Retry
          </button>
        )}
      </div>
    </li>
  )
})
