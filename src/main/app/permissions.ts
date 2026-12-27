// Permission policy for the default session (design D2 hardening). The same rule answers permission requests
// and permission checks, so a check can never report "granted" for something a request would refuse.

/** Allowed for every frame: fullscreen video (local player, YouTube embed) and sanitized clipboard writes. */
const ANY_FRAME = new Set(['fullscreen', 'clipboard-sanitized-write'])
/** Allowed only for the app's own top-level page: the Paste tab's Cmd/Ctrl+V fallback reads the clipboard. */
const APP_TOP_FRAME_ONLY = new Set(['clipboard-read'])

export interface PermissionContext {
  /** URL (or origin) of the frame asking. */
  requestingUrl?: string | null
  isMainFrame?: boolean
}

function originOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

export function isPermissionAllowed(permission: string, ctx: PermissionContext, appOrigin: string): boolean {
  if (ANY_FRAME.has(permission)) return true
  if (APP_TOP_FRAME_ONLY.has(permission)) return ctx.isMainFrame === true && originOf(ctx.requestingUrl) === appOrigin
  return false
}
