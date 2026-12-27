import type { AppError, AppErrorCode, Result } from '@shared/types'

/** Plain-language messages shown to the user as-is. Each failure class has its own wording (connectivity spec). */
export const MESSAGES: Record<AppErrorCode, string> = {
  offline: 'You’re offline. This needs an internet connection; Library, History and Convert still work.',
  no_api_key: 'YouTube search needs your own YouTube Data API key. Add one in Settings.',
  quota_exceeded:
    'The daily YouTube search limit for your API key has been reached. It resets at midnight Pacific time. Paste and Library still work.',
  invalid_api_key: 'YouTube rejected your API key: it is invalid or no longer allowed. Check it in Settings.',
  video_unavailable: 'This video isn’t available for download.',
  age_restricted: 'Age-restricted videos can’t be downloaded without signing in to YouTube, which media-shelf doesn’t support.',
  members_only: 'Members-only videos can’t be downloaded without signing in to YouTube, which media-shelf doesn’t support.',
  not_embeddable: 'This video can’t be played in the app. Open it in your browser instead.',
  folder_unavailable: 'The download folder isn’t available. Reconnect the drive or choose another folder in Settings.',
  folder_not_writable: 'The folder can’t be written to. Choose another folder or save to the download folder instead.',
  unsupported_link: 'This isn’t a supported YouTube or Internet Archive link.',
  unsupported_file: 'This file has no readable audio or video.',
  downloader_outdated: 'The downloader couldn’t read this video, even after updating. Try again later.',
  file_missing: 'The file is no longer at its saved location.',
  not_found: 'This item no longer exists.',
  cancelled: 'Cancelled.',
  unknown: 'Something went wrong. Try again.'
}

export function appError<E extends AppErrorCode>(code: E, message: string = MESSAGES[code]): AppError<E> {
  return { code, message }
}

export function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function fail<E extends AppErrorCode>(code: E, message?: string): Result<never, E> {
  return { ok: false, error: appError(code, message) }
}

/** An error carrying a user-facing AppError, thrown inside services and job executors. */
export class AppFailure extends Error {
  constructor(public readonly appError: AppError) {
    super(appError.message)
    this.name = 'AppFailure'
  }

  static of(code: AppErrorCode, message?: string): AppFailure {
    return new AppFailure(appError(code, message))
  }
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppFailure) return err.appError
  return appError('unknown')
}
