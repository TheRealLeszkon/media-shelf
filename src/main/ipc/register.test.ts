import { describe, expect, it, vi } from 'vitest'
import { EVENT_CHANNELS, INVOKE_CHANNELS, type InvokeChannel } from '@shared/ipc'
import { EventSink, registerInvokeHandlers, trustedOrigins, UntrustedSenderError, type Handlers, type IpcMainLike, type InvokeEventLike } from './register'

class FakeIpcMain implements IpcMainLike {
  handlers = new Map<string, (event: InvokeEventLike, ...args: unknown[]) => unknown>()
  handle(channel: string, listener: (event: InvokeEventLike, ...args: unknown[]) => unknown) {
    if (this.handlers.has(channel)) throw new Error(`duplicate ${channel}`)
    this.handlers.set(channel, listener)
  }
  removeHandler(channel: string) {
    this.handlers.delete(channel)
  }
  invoke(channel: string, url: string | undefined, ...args: unknown[]) {
    return this.handlers.get(channel)!({ senderFrame: url ? { url } : null }, ...args)
  }
}

/** Every channel answered by a spy that echoes its channel and args. */
function echoHandlers(): Handlers {
  return Object.fromEntries(INVOKE_CHANNELS.map((c) => [c, vi.fn((...args: unknown[]) => ({ channel: c, args }))])) as unknown as Handlers
}

const APP = 'http://127.0.0.1:47831'
const trusted = trustedOrigins(() => [APP])

describe('registerInvokeHandlers', () => {
  it('registers exactly one handler for every InvokeContract channel', () => {
    const ipc = new FakeIpcMain()
    registerInvokeHandlers(ipc, echoHandlers(), trusted)
    expect([...ipc.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort())
  })

  it('forwards arguments and results from trusted renderer frames', async () => {
    const ipc = new FakeIpcMain()
    const handlers = echoHandlers()
    registerInvokeHandlers(ipc, handlers, trusted)
    await expect(ipc.invoke('library:remove', `${APP}/#/library`, 'id-1')).resolves.toEqual({ channel: 'library:remove', args: ['id-1'] })
    expect(handlers['library:remove']).toHaveBeenCalledWith('id-1')
  })

  it('refuses calls from other origins (e.g. the YouTube iframe) and frameless senders', async () => {
    const ipc = new FakeIpcMain()
    const handlers = echoHandlers()
    registerInvokeHandlers(ipc, handlers, trusted)
    await expect(ipc.invoke('settings:get', 'https://www.youtube.com/embed/x')).rejects.toBeInstanceOf(UntrustedSenderError)
    await expect(ipc.invoke('settings:get', 'http://127.0.0.1:9999/')).rejects.toBeInstanceOf(UntrustedSenderError)
    await expect(ipc.invoke('settings:get', undefined)).rejects.toBeInstanceOf(UntrustedSenderError)
    expect(handlers['settings:get']).not.toHaveBeenCalled()
  })

  it('throws at startup if a handler is missing', () => {
    const partial = echoHandlers() as Partial<Handlers>
    delete partial['history:recordPlay' as InvokeChannel]
    expect(() => registerInvokeHandlers(new FakeIpcMain(), partial as Handlers, trusted)).toThrow(/history:recordPlay/)
  })

  it('can be re-registered and unregistered', () => {
    const ipc = new FakeIpcMain()
    registerInvokeHandlers(ipc, echoHandlers(), trusted)
    const dispose = registerInvokeHandlers(ipc, echoHandlers(), trusted)
    dispose()
    expect(ipc.handlers.size).toBe(0)
  })
})

describe('EventSink', () => {
  it('broadcasts typed events and drops destroyed targets', () => {
    const sink = new EventSink()
    const live = { send: vi.fn(), isDestroyed: () => false }
    const dead = { send: vi.fn(), isDestroyed: () => true }
    sink.add(live)
    sink.add(dead)
    sink.emit('connectivity:changed', 'offline')
    sink.emit('library:changed')
    expect(live.send.mock.calls).toEqual([['connectivity:changed', 'offline'], ['library:changed', undefined]])
    expect(dead.send).not.toHaveBeenCalled()
    expect(EVENT_CHANNELS).toContain('library:changed')
  })
})
