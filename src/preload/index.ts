import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc'
import type { EventChannel, InvokeChannel, MediaShelfApi } from '@shared/ipc'

const invokeAllowed = new Set<string>(INVOKE_CHANNELS)
const eventAllowed = new Set<string>(EVENT_CHANNELS)

export const api: MediaShelfApi = {
  invoke(channel: InvokeChannel, ...args: unknown[]) {
    if (!invokeAllowed.has(channel)) return Promise.reject(new Error(`Unknown channel: ${channel}`))
    return ipcRenderer.invoke(channel, ...args)
  },
  on(event: EventChannel, listener: (payload: unknown) => void) {
    if (!eventAllowed.has(event)) throw new Error(`Unknown event: ${event}`)
    const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on(event, wrapped)
    return () => {
      ipcRenderer.removeListener(event, wrapped)
    }
  },
  getPathForFile(file: File) {
    return webUtils.getPathForFile(file)
  }
} as MediaShelfApi

contextBridge.exposeInMainWorld('mediaShelf', api)
