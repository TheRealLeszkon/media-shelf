// Activity UI (7.3): order, kind, format and state; progress/speed/ETA; Cancel, Retry, Clear finished;
// waiting for connection and paused; loading/empty/offline/error states; cheap progress updates.
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import type { Job } from '@shared/types'
import { fireEvent, openSection, renderApp, waitFor, within } from '../test/utils'
import { createMockApi } from '../mocks/mockApi'

function seeded() {
  const mock = createMockApi()
  const t = Date.now()
  const j = (p: Partial<Job>) => mock.makeJob(p)
  mock.jobs = [
    j({ title: 'Song A', state: 'running', createdAt: t + 1, progress: { percent: 42.4, speedBps: 2_500_000, etaSec: 75 } }),
    j({ title: 'Clip.mov', kind: 'conversion', source: 'local', preset: 'mp4_smaller', format: 'mp4', state: 'running', createdAt: t + 2, progress: { percent: 10, speedBps: null, etaSec: null } }),
    j({ title: 'Song B', state: 'waiting', createdAt: t + 3 }),
    j({ title: 'Song C', state: 'waiting_for_connection', createdAt: t + 4 }),
    j({ title: 'Song D', state: 'paused', createdAt: t + 5, progress: { percent: 60, speedBps: null, etaSec: null } }),
    j({ title: 'Song E', state: 'completed', createdAt: t + 6 }),
    j({ title: 'Private one', state: 'failed', createdAt: t + 7, error: { code: 'video_unavailable', message: "This video isn't available for download" } }),
    j({ title: 'Song F', state: 'cancelled', createdAt: t + 8 })
  ]
  return mock
}

describe('Activity', () => {
  it('lists jobs in the order they were added with kind, format and state', async () => {
    const mock = seeded()
    mock.jobs = [...mock.jobs].reverse() // order must come from createdAt, not array order
    await renderApp(mock)
    const view = await openSection('Activity', 'activity')
    const rows = await view.findAllByTestId('job-row')
    expect(rows.map((r) => r.querySelector('.job__title')!.textContent)).toEqual(['Song A', 'Clip.mov', 'Song B', 'Song C', 'Song D', 'Song E', 'Private one', 'Song F'])
    expect(rows.map((r) => r.querySelector('.job__state')!.textContent)).toEqual([
      'Running',
      'Running',
      'Waiting',
      'Waiting for connection',
      'Paused',
      'Completed',
      'Failed',
      'Cancelled'
    ])
    expect(rows[0]!.textContent).toContain('Download')
    expect(rows[0]!.textContent).toContain('MP3')
    expect(rows[1]!.textContent).toContain('Conversion')
    expect(rows[1]!.textContent).toContain('MP4 smaller')
  })

  it('shows percent, speed and time remaining for a running download; percent only for a conversion', async () => {
    await renderApp(seeded())
    const view = await openSection('Activity', 'activity')
    const [download, conversion] = await view.findAllByTestId('job-row')
    expect(download!.textContent).toContain('42%')
    expect(download!.textContent).toContain('2.5 MB/s')
    expect(download!.textContent).toContain('1:15 left')
    expect(within(download!).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('42.4')
    expect(conversion!.textContent).toContain('10%')
    expect(conversion!.textContent).not.toContain('/s')
  })

  it('updates progress from jobs:changed events', async () => {
    const mock = seeded()
    await renderApp(mock)
    const view = await openSection('Activity', 'activity')
    await view.findAllByTestId('job-row')
    act(() => mock.updateJob(mock.jobs[0]!.id, { progress: { percent: 77, speedBps: 1_000_000, etaSec: 12 } }))
    const first = view.getAllByTestId('job-row')[0]!
    expect(first.textContent).toContain('77%')
    expect(first.textContent).toContain('12 s left')
  })

  it('explains waiting for connection, paused and failed states', async () => {
    await renderApp(seeded())
    const view = await openSection('Activity', 'activity')
    const rows = await view.findAllByTestId('job-row')
    expect(rows[3]!.textContent).toContain('Will start when the app is back online.')
    expect(rows[4]!.textContent).toContain('Paused while offline. Resumes automatically.')
    expect(rows[6]!.textContent).toContain("This video isn't available for download")
  })

  it('cancel, retry and clear finished call the queue and reflect the result', async () => {
    const mock = seeded()
    await renderApp(mock)
    const view = await openSection('Activity', 'activity')
    await view.findAllByTestId('job-row')
    fireEvent.click(view.getByRole('button', { name: 'Cancel Song A' }))
    await waitFor(() => expect(view.getAllByTestId('job-row')[0]!.dataset['state']).toBe('cancelled'))
    expect(mock.callsTo('jobs:cancel')).toEqual([[mock.jobs[0]!.id]])

    fireEvent.click(view.getByRole('button', { name: 'Retry Private one' }))
    await waitFor(() => expect(view.getAllByTestId('job-row')[6]!.dataset['state']).toBe('waiting'))

    // Cancel is offered for waiting, waiting-for-connection, running and paused; Retry for failed and cancelled.
    expect(view.getByRole('button', { name: 'Cancel Song C' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Cancel Song D' })).toBeTruthy()
    expect(view.queryByRole('button', { name: 'Cancel Song E' })).toBeNull()
    expect(view.getByRole('button', { name: 'Retry Song F' })).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: 'Clear finished' }))
    await waitFor(() => expect(view.getAllByTestId('job-row').map((r) => r.dataset['state'])).toEqual(['running', 'waiting', 'waiting_for_connection', 'paused', 'waiting']))
    expect(mock.callsTo('jobs:clearFinished')).toHaveLength(1)
  })

  it('shows the empty state with links to Paste and Convert', async () => {
    await renderApp()
    const view = await openSection('Activity', 'activity')
    expect(await view.findByTestId('activity-empty')).toBeTruthy()
    expect((view.getByRole('button', { name: 'Clear finished' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(view.getByRole('button', { name: 'Paste links' }))
  })

  it('shows a loading state, then an error with Try again if the queue cannot be read', async () => {
    const mock = createMockApi()
    await renderApp(mock)
    const release = mock.hold('jobs:list')
    const view = await openSection('Activity', 'activity')
    expect(view.getByText('Loading queue…')).toBeTruthy()
    mock.failNext('jobs:list', 'runner unavailable')
    release()
    expect(await view.findByText("Couldn't load the queue.")).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: 'Try again' }))
    expect(await view.findByTestId('activity-empty')).toBeTruthy()
  })

  it('shows the offline notice', async () => {
    const mock = seeded()
    await renderApp(mock)
    const view = await openSection('Activity', 'activity')
    act(() => mock.setConnectivity('offline'))
    expect(view.getByTestId('activity-offline').textContent).toContain('resume automatically')
  })

  it('handles frequent progress updates without long blocks', async () => {
    const mock = createMockApi()
    mock.jobs = Array.from({ length: 50 }, (_, i) => mock.makeJob({ title: `Job ${i}`, state: i < 2 ? 'running' : 'waiting', createdAt: i }))
    await renderApp(mock)
    const view = await openSection('Activity', 'activity')
    await view.findAllByTestId('job-row')
    let worst = 0
    for (let tick = 0; tick < 40; tick++) {
      const t0 = performance.now()
      act(() => {
        mock.updateJob(mock.jobs[0]!.id, { progress: { percent: tick * 2, speedBps: 1e6, etaSec: 100 - tick } })
      })
      worst = Math.max(worst, performance.now() - t0)
    }
    expect(view.getAllByTestId('job-row')[0]!.textContent).toContain('78%')
    expect(worst).toBeLessThan(50)
  })
})
