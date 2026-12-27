// OS integrations used by the IPC handlers. Production wires Electron's dialog/shell; tests pass fakes.

export interface NativeAdapters {
  openExternal(url: string): Promise<void>
  /** Moves a file to the Trash (macOS) or Recycle Bin (Windows). */
  trashItem(path: string): Promise<void>
  showItemInFolder(path: string): void
  /** System folder picker; null if cancelled. */
  pickFolder(defaultPath?: string): Promise<string | null>
  /** System file picker; [] if cancelled. */
  pickFiles(opts: { multi: boolean; extensions: string[]; defaultPath?: string; title?: string }): Promise<string[]>
}

export const MEDIA_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'aif', 'aiff', 'wma', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'mts', '3gp', 'ogv', 'flv']
