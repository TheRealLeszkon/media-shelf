// Browser preview: the mock API with a large Library/History and a simulated running download,
// so the UI can be checked without Electron. Query params pick states, e.g. ?offline&search=quota&platform=win32.
import type { MediaShelfApi } from '@shared/ipc'
import type { SearchErrorCode } from '@shared/types'
import { createMockApi } from './mockApi'

export function createPreviewApi(): MediaShelfApi {
  const q = new URLSearchParams(window.location.search)
  const mock = createMockApi({
    platform: q.get('platform') === 'win32' ? 'win32' : 'darwin',
    connectivity: q.has('offline') ? 'offline' : 'online',
    library: q.has('empty') ? 0 : 10_000,
    history: q.has('empty') ? 0 : 10_000,
    search: (q.get('search') as SearchErrorCode | 'results' | 'empty' | null) ?? 'results',
    settings: q.has('nokey') ? { apiKeyStatus: 'missing' } : {}
  })
  mock.missingIds.add('lib-2')
  const running = mock.makeJob({ title: 'Lofi beats to study to', state: 'running', progress: { percent: 0, speedBps: 2_400_000, etaSec: 90 } })
  mock.jobs = [
    mock.makeJob({ title: 'Night drive mix', state: 'completed', format: 'mp4' }),
    running,
    mock.makeJob({ title: 'Piano session', state: 'waiting' }),
    mock.makeJob({ title: 'Private video', state: 'failed', error: { code: 'video_unavailable', message: "This video isn't available for download" } })
  ]
  setInterval(() => {
    const j = mock.jobs.find((x) => x.id === running.id)
    if (!j || j.state !== 'running') return
    const pct = Math.min(100, (j.progress.percent ?? 0) + 1)
    mock.updateJob(j.id, pct >= 100 ? { state: 'completed', progress: { percent: 100, speedBps: null, etaSec: null } } : { progress: { percent: pct, speedBps: 2_000_000 + Math.random() * 800_000, etaSec: (100 - pct) * 0.9 } })
  }, 1000)
  ;(window as unknown as { mock: unknown }).mock = mock
  return mock.api
}
