// yt-dlp downloads MP4 video and audio as two streams, each reporting 0-100%. This folds them into one
// monotonic percentage: the first stream (video, usually the bulk) maps to 0-85%, later streams to 85-100%.

export class StreamProgressMerger {
  private stream = 0
  private lastBytes = -1
  private lastPercent = 0

  constructor(private readonly expectedStreams: number) {}

  update(downloadedBytes: number | null, percent: number | null): number | null {
    if (percent === null) return null
    if (downloadedBytes !== null) {
      if (downloadedBytes < this.lastBytes) this.stream++
      this.lastBytes = downloadedBytes
    }
    let overall: number
    if (this.expectedStreams <= 1) overall = percent
    else if (this.stream === 0) overall = percent * 0.85
    else overall = 85 + percent * 0.15
    this.lastPercent = Math.max(this.lastPercent, Math.min(100, overall))
    return this.lastPercent
  }
}
