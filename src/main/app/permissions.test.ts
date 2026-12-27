import { describe, expect, it } from 'vitest'
import { isPermissionAllowed } from './permissions'

const APP = 'http://127.0.0.1:47831'

describe('permission policy', () => {
  it('allows clipboard-read only for the app origin top frame (Paste tab Cmd/Ctrl+V fallback)', () => {
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: `${APP}/`, isMainFrame: true }, APP)).toBe(true)
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: APP, isMainFrame: true }, APP)).toBe(true) // checks pass an origin
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: `${APP}/`, isMainFrame: false }, APP)).toBe(false)
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: 'https://www.youtube.com/embed/x', isMainFrame: false }, APP)).toBe(false)
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: 'https://www.youtube.com/', isMainFrame: true }, APP)).toBe(false)
    expect(isPermissionAllowed('clipboard-read', { requestingUrl: 'not a url', isMainFrame: true }, APP)).toBe(false)
  })

  it('keeps fullscreen and sanitized clipboard writes, and refuses everything else', () => {
    expect(isPermissionAllowed('fullscreen', { requestingUrl: 'https://www.youtube.com/embed/x', isMainFrame: false }, APP)).toBe(true)
    expect(isPermissionAllowed('clipboard-sanitized-write', { requestingUrl: `${APP}/`, isMainFrame: true }, APP)).toBe(true)
    for (const p of ['media', 'geolocation', 'notifications', 'midi', 'openExternal', 'hid', 'serial'])
      expect(isPermissionAllowed(p, { requestingUrl: `${APP}/`, isMainFrame: true }, APP)).toBe(false)
  })
})
