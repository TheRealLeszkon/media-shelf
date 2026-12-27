import { describe, expect, it } from 'vitest'
import { EVENT_CHANNELS, INVOKE_CHANNELS } from './ipc'
import type { EventContract, InvokeContract } from './ipc'
import { mediaUrl } from './types'

// Compile-time: every contract key must appear in the runtime channel lists.
type MissingInvoke = Exclude<keyof InvokeContract, (typeof INVOKE_CHANNELS)[number]>
type MissingEvent = Exclude<keyof EventContract, (typeof EVENT_CHANNELS)[number]>
const noMissingInvoke: MissingInvoke extends never ? true : false = true
const noMissingEvent: MissingEvent extends never ? true : false = true

describe('ipc contract', () => {
  it('lists every channel once', () => {
    expect(noMissingInvoke && noMissingEvent).toBe(true)
    expect(new Set(INVOKE_CHANNELS).size).toBe(INVOKE_CHANNELS.length)
    expect(new Set(EVENT_CHANNELS).size).toBe(EVENT_CHANNELS.length)
  })

  it('builds media:// urls with encoded ids', () => {
    expect(mediaUrl('item', 'a b')).toBe('media://item/a%20b')
  })
})
