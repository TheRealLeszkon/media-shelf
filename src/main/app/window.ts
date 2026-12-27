import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron'

// Window chrome (task 2.3, design D10/D11): hiddenInset traffic lights on macOS, title bar overlay on
// Windows, hidden until ready-to-show, with a theme-matched background so there is no white flash.

export const THEME = {
  // Must match --bg / --text in src/renderer/src/styles/global.css.
  dark: { background: '#1d1d1f', overlay: '#1d1d1f', symbols: '#ececf0' },
  light: { background: '#ffffff', overlay: '#ffffff', symbols: '#1d1d1f' }
} as const

// Matches the 34 px drag strip the renderer reserves on Windows.
export const TITLE_BAR_HEIGHT = 34

export function titleBarOverlay(dark: boolean): TitleBarOverlayOptions {
  const t = dark ? THEME.dark : THEME.light
  return { color: t.overlay, symbolColor: t.symbols, height: TITLE_BAR_HEIGHT }
}

export function windowOptions(platform: NodeJS.Platform, dark: boolean, preloadPath: string): BrowserWindowConstructorOptions {
  const chrome: BrowserWindowConstructorOptions =
    platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay(dark) }
  return {
    width: 1200,
    height: 800,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'media-shelf',
    backgroundColor: (dark ? THEME.dark : THEME.light).background,
    ...chrome,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  }
}
