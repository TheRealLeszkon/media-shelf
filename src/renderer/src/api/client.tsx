// Typed client over window.mediaShelf (the only route to the main process).
// Components get the API from context so tests and the browser preview can inject the in-memory mock.

import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import type { EventChannel, EventContract, InvokeArgs, InvokeChannel, InvokeResult, MediaShelfApi } from '@shared/ipc'

const ApiContext = createContext<MediaShelfApi | null>(null)

export function ApiProvider({ api, children }: { api: MediaShelfApi; children: ReactNode }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
}

export function useApi(): MediaShelfApi {
  const api = useContext(ApiContext) ?? (typeof window !== 'undefined' ? window.mediaShelf : undefined)
  if (!api) throw new Error('media-shelf API is not available')
  return api
}

/** Convenience wrapper so call sites read `call('library:query', q)`. */
export function invoke<C extends InvokeChannel>(
  api: MediaShelfApi,
  channel: C,
  ...args: InvokeArgs<C>
): Promise<InvokeResult<C>> {
  return api.invoke(channel, ...args)
}

/** Subscribes to a main-process event for the component's lifetime; the latest handler is always used. */
export function useApiEvent<E extends EventChannel>(event: E, handler: (payload: EventContract[E]) => void): void {
  const api = useApi()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => api.on(event, (payload) => ref.current(payload)), [api, event])
}
