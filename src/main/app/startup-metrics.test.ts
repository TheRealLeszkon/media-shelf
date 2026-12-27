import { describe, expect, it } from 'vitest'
import { openDatabase } from '../db/database'
import { StartupMetricsRecorder } from './startup-metrics'

describe('StartupMetricsRecorder', () => {
  it('records launch-to-visible and launch-to-input-ready for the latest start', () => {
    const db = openDatabase(':memory:')
    let t = 1_000_000
    const first = new StartupMetricsRecorder(db, 1_000_000, () => t)
    first.begin()
    t += 300
    first.markWindowVisible()
    t += 500
    first.markInputReady()
    expect(first.latest()).toEqual({ launchedAt: 1_000_000, windowVisibleMs: 300, inputReadyMs: 800 })

    // A second start writes a new row; the latest one is reported.
    t = 2_000_000
    const second = new StartupMetricsRecorder(db, 2_000_000, () => t)
    second.begin()
    expect(second.latest()).toEqual({ launchedAt: 2_000_000, windowVisibleMs: null, inputReadyMs: null })
    t += 120
    second.markWindowVisible()
    t += 200
    second.markInputReady()
    t += 5000
    second.markInputReady() // renderer reload: ignored
    expect(second.latest()).toEqual({ launchedAt: 2_000_000, windowVisibleMs: 120, inputReadyMs: 320 })
  })

  it('keeps a bounded log', () => {
    const db = openDatabase(':memory:')
    for (let i = 0; i < 70; i++) new StartupMetricsRecorder(db, i).begin()
    expect((db.prepare('SELECT COUNT(*) AS n FROM startup_metrics').get() as { n: number }).n).toBeLessThanOrEqual(51)
  })
})
