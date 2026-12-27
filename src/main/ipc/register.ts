import { INVOKE_CHANNELS, type EventChannel, type EventContract, type InvokeArgs, type InvokeChannel, type InvokeResult } from '@shared/ipc'

// Typed ipcMain registration (task 2.1). `Handlers` must have exactly one entry per InvokeContract channel,
// so a missing or misspelled handler is a compile error, and registration checks the runtime list too.

export type Handler<C extends InvokeChannel> = (...args: InvokeArgs<C>) => InvokeResult<C> | Promise<InvokeResult<C>>
export type Handlers = { [C in InvokeChannel]: Handler<C> }

/** The subset of Electron's IpcMainInvokeEvent we rely on. */
export interface InvokeEventLike {
  senderFrame?: { url: string } | null
}

/** The subset of Electron's ipcMain we rely on (lets tests pass a fake). */
export interface IpcMainLike {
  handle(channel: string, listener: (event: InvokeEventLike, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
}

export class UntrustedSenderError extends Error {
  constructor(channel: string) {
    super(`Refused ${channel}: sender is not the app renderer`)
    this.name = 'UntrustedSenderError'
  }
}

/**
 * Registers one handler per channel. Calls from frames outside the app origin (e.g. an embedded YouTube
 * iframe or a navigated-away page) are refused before reaching the handler.
 */
export function registerInvokeHandlers(ipc: IpcMainLike, handlers: Handlers, isTrustedSender: (frameUrl: string | undefined) => boolean): () => void {
  const missing = INVOKE_CHANNELS.filter((c) => typeof handlers[c] !== 'function')
  if (missing.length) throw new Error(`Missing IPC handlers: ${missing.join(', ')}`)
  for (const channel of INVOKE_CHANNELS) {
    const handler = handlers[channel] as (...args: unknown[]) => unknown
    ipc.removeHandler(channel)
    ipc.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event.senderFrame?.url)) throw new UntrustedSenderError(channel)
      return handler(...args)
    })
  }
  return () => {
    for (const channel of INVOKE_CHANNELS) ipc.removeHandler(channel)
  }
}

/** Accepts only frames whose origin is one of the app origins (loopback server or dev server). */
export function trustedOrigins(getOrigins: () => string[]): (frameUrl: string | undefined) => boolean {
  return (frameUrl) => {
    if (!frameUrl) return false
    let origin: string
    try {
      origin = new URL(frameUrl).origin
    } catch {
      return false
    }
    return getOrigins().includes(origin)
  }
}

export interface WebContentsLike {
  send(channel: string, payload: unknown): void
  isDestroyed(): boolean
}

/** Typed main -> renderer events (EventContract). */
export class EventSink {
  private targets = new Set<WebContentsLike>()

  add(target: WebContentsLike): void {
    this.targets.add(target)
  }

  remove(target: WebContentsLike): void {
    this.targets.delete(target)
  }

  emit<E extends EventChannel>(event: E, ...payload: EventContract[E] extends void ? [] : [EventContract[E]]): void {
    for (const t of this.targets) {
      if (t.isDestroyed()) {
        this.targets.delete(t)
        continue
      }
      t.send(event, payload[0])
    }
  }
}
