// Loads a large paged list (Library, History) on demand: only pages that come into view are fetched.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Page } from '@shared/types'

export const PAGE_SIZE = 100

export interface PagedQuery<T> {
  /** null until the first page has loaded. */
  total: number | null
  loading: boolean
  error: string | null
  getItem(index: number): T | undefined
  ensureRange(start: number, end: number): void
  reload(): void
  /** Replace one loaded item in place (e.g. after a missing-file check). */
  patchItems(fn: (item: T) => T): void
}

export function usePagedQuery<T>(fetchPage: (offset: number, limit: number) => Promise<Page<T>>, deps: unknown[]): PagedQuery<T> {
  const pagesRef = useRef(new Map<number, T[]>())
  const inflightRef = useRef(new Set<number>())
  const genRef = useRef(0)
  const rangeRef = useRef<[number, number]>([0, PAGE_SIZE])
  const fetchRef = useRef(fetchPage)
  fetchRef.current = fetchPage
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [, setVersion] = useState(0)
  const [reloadToken, setReloadToken] = useState(0)

  const load = useCallback((page: number, gen: number) => {
    if (inflightRef.current.has(page) || pagesRef.current.has(page)) return
    inflightRef.current.add(page)
    fetchRef.current(page * PAGE_SIZE, PAGE_SIZE).then(
      (res) => {
        if (gen !== genRef.current) return
        inflightRef.current.delete(page)
        pagesRef.current.set(page, res.items)
        setTotal(res.total)
        setLoading(false)
        setError(null)
        setVersion((v) => v + 1)
      },
      (err: unknown) => {
        if (gen !== genRef.current) return
        inflightRef.current.delete(page)
        setLoading(false)
        setError(err instanceof Error ? err.message : String(err))
      }
    )
  }, [])

  useEffect(() => {
    const gen = ++genRef.current
    pagesRef.current = new Map()
    inflightRef.current = new Set()
    setLoading(true)
    setError(null)
    load(0, gen)
    const [start, end] = rangeRef.current
    for (let p = Math.floor(start / PAGE_SIZE); p <= Math.floor(Math.max(start, end - 1) / PAGE_SIZE); p++) load(p, gen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, reloadToken, load])

  const ensureRange = useCallback(
    (start: number, end: number) => {
      rangeRef.current = [start, end]
      const first = Math.floor(start / PAGE_SIZE)
      const last = Math.floor(Math.max(start, end - 1) / PAGE_SIZE)
      for (let p = first; p <= last; p++) load(p, genRef.current)
    },
    [load]
  )

  const getItem = useCallback((index: number) => pagesRef.current.get(Math.floor(index / PAGE_SIZE))?.[index % PAGE_SIZE], [])

  const reload = useCallback(() => setReloadToken((t) => t + 1), [])

  const patchItems = useCallback((fn: (item: T) => T) => {
    for (const [k, items] of pagesRef.current) pagesRef.current.set(k, items.map(fn))
    setVersion((v) => v + 1)
  }, [])

  return { total, loading, error, getItem, ensureRange, reload, patchItems }
}
