import { describe, expect, it } from 'vitest'
import { StreamProgressMerger } from './progress-merger'

describe('StreamProgressMerger', () => {
  it('keeps MP4 progress monotonic across the video and audio streams', () => {
    const m = new StreamProgressMerger(2)
    const seen = [
      m.update(0, 0),
      m.update(500, 50),
      m.update(1000, 100), // video done
      m.update(10, 1), // audio starts: bytes reset
      m.update(100, 100)
    ]
    expect(seen).toEqual([0, 42.5, 85, 85.15, 100])
  })

  it('passes single-stream (MP3) progress through', () => {
    const m = new StreamProgressMerger(1)
    expect(m.update(1, 30)).toBe(30)
    expect(m.update(null, null)).toBeNull()
  })
})
