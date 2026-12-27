import type { ConversionPreset, JobSource, JobState, Platform } from '@shared/types'

export const SOURCE_LABEL: Record<JobSource, string> = {
  youtube: 'YouTube',
  archive: 'Internet Archive',
  local: 'Local file'
}

export const PRESET_LABEL: Record<ConversionPreset, string> = {
  mp3_320: 'MP3 320',
  mp4_compatible: 'MP4 compatible',
  mp4_smaller: 'MP4 smaller',
  extract_audio: 'Extract audio'
}

export const PRESET_HINT: Record<ConversionPreset, string> = {
  mp3_320: '320 kbps MP3 audio',
  mp4_compatible: 'H.264 video and AAC audio at the source resolution',
  mp4_smaller: 'H.264 and AAC, scaled down to at most 720p',
  extract_audio: "MP3 320 from a video's audio track"
}

export const PRESETS: ConversionPreset[] = ['mp3_320', 'mp4_compatible', 'mp4_smaller', 'extract_audio']

export const JOB_STATE_LABEL: Record<JobState, string> = {
  waiting: 'Waiting',
  waiting_for_connection: 'Waiting for connection',
  running: 'Running',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

export function showInFolderLabel(platform: Platform): string {
  return platform === 'win32' ? 'Show in Explorer' : 'Show in Finder'
}

export function trashName(platform: Platform): string {
  return platform === 'win32' ? 'Recycle Bin' : 'Trash'
}
