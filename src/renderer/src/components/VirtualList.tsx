// Minimal fixed-row-height virtual list. Only the rows in view (plus a small overscan) are in the DOM,
// and React only re-renders when the first visible row index changes, so scrolling 10,000+ rows
// stays cheap. Rows are absolutely positioned with transforms (compositor-friendly).

import { useEffect, useLayoutEffect, useRef, useState, type Key, type ReactNode } from 'react'

export interface VirtualListProps {
  itemCount: number
  itemHeight: number
  renderItem(index: number): ReactNode
  getKey?(index: number): Key
  overscan?: number
  /** Called with the visible (non-overscan) range [start, end) whenever it changes. */
  onRangeChange?(start: number, end: number): void
  /** Optional overlay rendered at the top, given the first visible index (e.g. a sticky day label). */
  renderSticky?(firstIndex: number): ReactNode
  /** Changing this scrolls back to the top (new search/filter). */
  resetKey?: unknown
  /** Used when the container has no measurable height (jsdom, hidden sections). */
  fallbackHeight?: number
  className?: string
  ariaLabel?: string
}

export function VirtualList({
  itemCount,
  itemHeight,
  renderItem,
  getKey,
  overscan = 6,
  onRangeChange,
  renderSticky,
  resetKey,
  fallbackHeight = 600,
  className,
  ariaLabel
}: VirtualListProps) {
  const ref = useRef<HTMLDivElement>(null)
  const firstRef = useRef(0)
  const [first, setFirst] = useState(0)
  const [height, setHeight] = useState(0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setHeight(el.clientHeight)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.scrollTop = 0
    firstRef.current = 0
    setFirst(0)
  }, [resetKey])

  const onScroll = () => {
    const el = ref.current
    if (!el) return
    const f = Math.max(0, Math.floor(el.scrollTop / itemHeight))
    if (f !== firstRef.current) {
      firstRef.current = f
      setFirst(f)
    }
  }

  const viewHeight = height || fallbackHeight
  const visibleCount = Math.ceil(viewHeight / itemHeight) + 1
  const firstVisible = Math.min(first, Math.max(0, itemCount - 1))
  const visibleEnd = Math.min(itemCount, firstVisible + visibleCount)
  const start = Math.max(0, firstVisible - overscan)
  const end = Math.min(itemCount, visibleEnd + overscan)

  const rangeCb = useRef(onRangeChange)
  rangeCb.current = onRangeChange
  useEffect(() => {
    rangeCb.current?.(firstVisible, visibleEnd)
  }, [firstVisible, visibleEnd])

  const rows: ReactNode[] = []
  for (let i = start; i < end; i++) {
    rows.push(
      <div
        key={getKey ? getKey(i) : i}
        className="vlist__row"
        role="listitem"
        aria-posinset={i + 1}
        aria-setsize={itemCount}
        data-index={i}
        style={{ height: itemHeight, transform: `translateY(${i * itemHeight}px)` }}
      >
        {renderItem(i)}
      </div>
    )
  }

  return (
    <div className={`vlist ${className ?? ''}`} ref={ref} onScroll={onScroll} tabIndex={0} aria-label={ariaLabel}>
      {renderSticky && itemCount > 0 && <div className="vlist__sticky">{renderSticky(firstVisible)}</div>}
      <div className="vlist__inner" role="list" aria-label={ariaLabel} style={{ height: itemCount * itemHeight }}>
        {rows}
      </div>
    </div>
  )
}
