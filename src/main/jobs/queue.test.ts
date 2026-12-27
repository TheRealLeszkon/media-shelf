import { describe, expect, it, vi } from 'vitest'
import type { JobState } from '@shared/types'
import { OfflineError, StallError } from '../net/errors'
import { JobQueue, MAX_STALLS, type QueueEvents } from './queue'
import { ControlledExecutor, makeJob, statesOf, tick } from './test-helpers'

function setup() {
  const exec = new ControlledExecutor()
  const transitions: Array<[string, JobState]> = []
  const events: QueueEvents = {
    state: (id, s) => transitions.push([id, s]),
    progress: vi.fn(),
    title: vi.fn(),
    networkFailure: vi.fn(),
    stalled: vi.fn()
  }
  const cleanup = vi.fn(async () => undefined)
  const queue = new JobQueue(exec.executor, events, cleanup)
  return { exec, queue, transitions, events, cleanup }
}

describe('JobQueue', () => {
  it('runs at most 2 jobs and starts the next as soon as one ends (spec: Five jobs queued)', async () => {
    const { exec, queue } = setup()
    for (const id of ['a', 'b', 'c', 'd', 'e']) queue.add(makeJob({ id }))
    await tick()
    expect(exec.running()).toEqual(['a', 'b'])
    expect(statesOf(queue.list())).toEqual({ a: 'running', b: 'running', c: 'waiting', d: 'waiting', e: 'waiting' })
    exec.complete('b')
    await tick()
    expect(exec.running()).toEqual(['a', 'c'])
    exec.fail('a')
    await tick()
    expect(exec.running()).toEqual(['c', 'd'])
    expect(exec.started).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps the order jobs were added, mixing downloads and conversions', async () => {
    const { exec, queue } = setup()
    queue.add(makeJob({ id: 'dl1' }))
    queue.add(makeJob({ id: 'conv', kind: 'conversion' }))
    queue.add(makeJob({ id: 'dl2' }))
    await tick()
    expect(queue.list().map((j) => [j.id, j.kind])).toEqual([['dl1', 'download'], ['conv', 'conversion'], ['dl2', 'download']])
    expect(exec.running()).toEqual(['dl1', 'conv'])
  })

  it('walks the state machine for success, failure and cancel', async () => {
    const { exec, queue, transitions, cleanup } = setup()
    queue.add(makeJob({ id: 'ok' }))
    queue.add(makeJob({ id: 'bad' }))
    queue.add(makeJob({ id: 'later' }))
    await tick()
    exec.complete('ok')
    exec.fail('bad')
    await tick()
    queue.cancel('later') // running now -> abort -> cancelled + partial cleanup
    await tick()
    const per = (id: string) => transitions.filter(([j]) => j === id).map(([, s]) => s)
    expect(per('ok')).toEqual(['waiting', 'running', 'completed'])
    expect(per('bad')).toEqual(['waiting', 'running', 'failed'])
    expect(per('later')).toEqual(['waiting', 'running', 'cancelled'])
    expect(queue.list().find((j) => j.id === 'bad')!.error?.code).toBe('video_unavailable')
    expect(cleanup.mock.calls.map((c) => (c as unknown as [{ id: string }])[0].id).sort()).toEqual(['bad', 'later'])
  })

  it('cancels a waiting job without running it', async () => {
    const { exec, queue } = setup()
    for (const id of ['a', 'b', 'c']) queue.add(makeJob({ id }))
    await tick()
    queue.cancel('c')
    exec.complete('a')
    await tick()
    expect(exec.started).toEqual(['a', 'b'])
    expect(statesOf(queue.list()).c).toBe('cancelled')
  })

  it('pauses running downloads and holds new ones while offline; conversions keep running', async () => {
    const { exec, queue } = setup()
    queue.add(makeJob({ id: 'dl' }))
    queue.add(makeJob({ id: 'conv', kind: 'conversion' }))
    queue.add(makeJob({ id: 'dl-wait' }))
    await tick()
    queue.setConnectivity('offline')
    await tick()
    expect(statesOf(queue.list())).toEqual({ dl: 'paused', conv: 'running', 'dl-wait': 'waiting_for_connection' })
    queue.add(makeJob({ id: 'new-offline' }))
    queue.add(makeJob({ id: 'conv2', kind: 'conversion' }))
    await tick()
    expect(statesOf(queue.list())['new-offline']).toBe('waiting_for_connection')
    expect(exec.running()).toEqual(['conv', 'conv2'])

    queue.setConnectivity('online')
    exec.complete('conv')
    exec.complete('conv2')
    await tick()
    // Resumes automatically, in the original order.
    expect(exec.running()).toEqual(['dl', 'dl-wait'])
  })

  it('pauses (not fails) a download whose connection drops, and reports the network failure', async () => {
    const { exec, queue, events } = setup()
    queue.add(makeJob({ id: 'a' }))
    queue.add(makeJob({ id: 'b' }))
    queue.add(makeJob({ id: 'c', kind: 'conversion' }))
    await tick()
    exec.fail('a', new OfflineError())
    await tick()
    expect(events.networkFailure).toHaveBeenCalled()
    expect(statesOf(queue.list())).toEqual({ a: 'paused', b: 'paused', c: 'running' })
    queue.setConnectivity('offline') // main confirms
    queue.setConnectivity('online')
    await tick()
    // Concurrency 2: the conversion is still running, so the first paused download resumes now...
    expect(statesOf(queue.list())).toEqual({ a: 'running', b: 'waiting', c: 'running' })
    exec.complete('c')
    await tick()
    // ...and the second as soon as a slot frees up.
    expect(exec.running().sort()).toEqual(['a', 'b'])
  })

  it('a stalled download is re-queued with its partial data and asks for a probe, without going offline', async () => {
    const { exec, queue, events, cleanup, transitions } = setup()
    queue.add(makeJob({ id: 'ia' }))
    queue.add(makeJob({ id: 'other' }))
    await tick()
    exec.fail('ia', new StallError(30_000))
    await tick()
    expect(events.stalled).toHaveBeenCalledTimes(1)
    expect(events.networkFailure).not.toHaveBeenCalled()
    expect(cleanup).not.toHaveBeenCalled()
    // Restarted (resumes via Range); the other download kept running: the queue did not flip offline.
    expect(exec.running().sort()).toEqual(['ia', 'other'])
    expect(transitions.filter(([j]) => j === 'ia').map(([, s]) => s)).toEqual(['waiting', 'running', 'waiting', 'running'])
  })

  it(`fails a download that stalls ${MAX_STALLS} times in a row`, async () => {
    const { exec, queue, cleanup } = setup()
    queue.add(makeJob({ id: 'ia' }))
    for (let i = 0; i < MAX_STALLS; i++) {
      await tick()
      exec.fail('ia', new StallError(30_000))
    }
    await tick()
    expect(statesOf(queue.list()).ia).toBe('failed')
    expect(queue.list()[0]!.error?.message).toMatch(/stalling/)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })

  it('reloads persisted jobs after a restart: interrupted running jobs restart (spec: Quit with jobs waiting)', async () => {
    const { exec, queue } = setup()
    queue.load(
      [
        makeJob({ id: 'interrupted', state: 'running' }),
        makeJob({ id: 'w1', state: 'waiting' }),
        makeJob({ id: 'w2', state: 'waiting' }),
        makeJob({ id: 'p', state: 'paused' }),
        makeJob({ id: 'done', state: 'completed' })
      ],
      'online'
    )
    await tick()
    expect(exec.running()).toEqual(['interrupted', 'w1'])
    expect(queue.list().map((j) => j.id)).toEqual(['interrupted', 'w1', 'w2', 'p'])
    expect(statesOf(queue.list())).toMatchObject({ w2: 'waiting', p: 'waiting' })
  })

  it('reloads downloads as waiting for connection when starting offline', async () => {
    const { exec, queue } = setup()
    queue.load([makeJob({ id: 'd', state: 'running' }), makeJob({ id: 'c', kind: 'conversion', state: 'waiting' })], 'offline')
    await tick()
    expect(statesOf(queue.list())).toEqual({ d: 'waiting_for_connection', c: 'running' })
    expect(exec.running()).toEqual(['c'])
  })

  it('re-adding a failed job (retry) runs it again; finished jobs can be removed', async () => {
    const { exec, queue } = setup()
    const job = makeJob({ id: 'r' })
    queue.add(job)
    await tick()
    exec.fail('r')
    await tick()
    queue.add({ ...job, state: 'waiting' })
    await tick()
    expect(exec.started).toEqual(['r', 'r'])
    exec.complete('r')
    await tick()
    queue.remove(['r'])
    expect(queue.list()).toEqual([])
  })

  it('shutdown stops processes without marking jobs finished', async () => {
    const { exec, queue, transitions } = setup()
    queue.add(makeJob({ id: 'a' }))
    await tick()
    queue.shutdown()
    await tick()
    expect(exec.running()).toEqual([])
    expect(transitions.at(-1)).toEqual(['a', 'running'])
  })

  it('forwards progress and title updates while running only', async () => {
    const { exec, queue, events } = setup()
    queue.add(makeJob({ id: 'a' }))
    await tick()
    exec.ctx('a').progress({ percent: 40, speedBps: 1000, etaSec: 3 })
    exec.ctx('a').title('Real title')
    expect(events.progress).toHaveBeenCalledWith('a', { percent: 40, speedBps: 1000, etaSec: 3 })
    expect(queue.list()[0]!.title).toBe('Real title')
  })
})
