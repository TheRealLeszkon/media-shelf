/** Leading + trailing throttle: fires at once, then at most once per `ms`, always delivering the last call. */
export function throttle(fn: () => void, ms: number): { (): void; flush(): void; cancel(): void } {
  let last = 0
  let timer: NodeJS.Timeout | null = null
  const fire = () => {
    timer = null
    last = Date.now()
    fn()
  }
  const throttled = () => {
    const wait = ms - (Date.now() - last)
    if (wait <= 0 && !timer) fire()
    else timer ??= setTimeout(fire, Math.max(0, wait))
  }
  throttled.flush = () => {
    if (timer) {
      clearTimeout(timer)
      fire()
    }
  }
  throttled.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  return throttled
}
