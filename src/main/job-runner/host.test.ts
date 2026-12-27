import { describe, expect, it } from 'vitest'
import { AppFailure } from '../errors'
import type { RunnerToMain } from '../jobs/protocol'
import type { Executor } from '../jobs/queue'
import { ControlledExecutor, makeJob, tick } from '../jobs/test-helpers'
import { RunnerHost } from './host'

const TOOLS = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', deno: 'deno', ytDlp: 'yt-dlp', ytDlpBundled: 'yt-dlp' }

/** Job "outdated" hits an extraction failure and asks for an update; everything else is controlled by the test. */
function setup(updateWaitMs = 10_000) {
  const exec = new ControlledExecutor()
  const sent: RunnerToMain[] = []
  let host!: RunnerHost
  const executor: Executor = async (job, ctx) => {
    if (job.id === 'outdated') {
      if (await host.requestUpdate()) return { outputPath: '/dl/x.mp3', title: 'x', sizeBytes: 1, format: 'mp3', mediaKind: 'audio', sourceId: null, thumbnailUrl: null }
      throw AppFailure.of('downloader_outdated')
    }
    return exec.executor(job, ctx)
  }
  host = new RunnerHost({ send: (m) => sent.push(m), executor, cleanup: async () => undefined, updateWaitMs })
  host.handle({ t: 'init', jobs: [], connectivity: 'online', tools: TOOLS, platform: 'darwin', cacheDir: '/cache' })
  const states = (id: string) => sent.filter((m): m is Extract<RunnerToMain, { t: 'state' }> => m.t === 'state' && m.id === id).map((m) => m.state)
  return { exec, sent, host, states }
}

describe('RunnerHost update-and-retry', () => {
  it('starts no new yt-dlp job while an update is pending; conversions and Internet Archive downloads still run', async () => {
    const { exec, host, sent, states } = setup()
    host.handle({ t: 'add', job: makeJob({ id: 'outdated' }) })
    await tick()
    expect(sent.some((m) => m.t === 'requestUpdate')).toBe(true)
    host.handle({ t: 'add', job: makeJob({ id: 'yt2' }) })
    host.handle({ t: 'add', job: makeJob({ id: 'conv', kind: 'conversion' }) })
    await tick()
    expect(exec.running()).toEqual(['conv']) // yt2 is held back, conv took the free slot
    expect(states('yt2')).toEqual(['waiting'])
    exec.complete('conv')
    host.handle({ t: 'add', job: makeJob({ id: 'ia', source: 'archive', input: { type: 'archive', archiveId: 'album', file: '01.mp3' } }) })
    await tick()
    expect(exec.running()).toEqual(['ia'])

    // The update finishes: the retried job completes and yt2 may start.
    const req = sent.find((m): m is Extract<RunnerToMain, { t: 'requestUpdate' }> => m.t === 'requestUpdate')!
    host.handle({ t: 'updateResult', reqId: req.reqId, updated: true })
    await tick()
    await tick()
    expect(states('outdated').at(-1)).toBe('completed')
    expect(exec.running().sort()).toEqual(['ia', 'yt2'])
  })

  it('gives up waiting for the update after the cap and fails the job with downloader_outdated', async () => {
    const { exec, host, sent, states } = setup(40)
    host.handle({ t: 'add', job: makeJob({ id: 'outdated' }) })
    host.handle({ t: 'add', job: makeJob({ id: 'yt2' }) })
    await tick()
    expect(exec.running()).toEqual([])
    await new Promise((r) => setTimeout(r, 80))
    await tick()
    const failed = sent.find((m): m is Extract<RunnerToMain, { t: 'state' }> => m.t === 'state' && m.id === 'outdated' && m.state === 'failed')
    expect(failed?.error?.code).toBe('downloader_outdated')
    expect(exec.running()).toEqual(['yt2'])
    expect(host.updatePending).toBe(false)
    // A late answer is ignored.
    const req = sent.find((m): m is Extract<RunnerToMain, { t: 'requestUpdate' }> => m.t === 'requestUpdate')!
    host.handle({ t: 'updateResult', reqId: req.reqId, updated: true })
    expect(states('outdated').at(-1)).toBe('failed')
  })
})
