# Proposal

## Why

I want one personal desktop app for macOS (Apple Silicon) and Windows that lets me find and play YouTube videos, save audio and video I want to keep, convert my own files, and see what I did, without juggling a browser, a downloader CLI and a converter. The repository is empty, so this change defines and builds version 1 from scratch.

## What Changes

- New Electron + React + TypeScript desktop app with SQLite storage and bundled ffmpeg and yt-dlp, shipped as one installer per platform.
- Native-feeling, dark-first shell that follows the system theme, with a sidebar: Search, Paste, Convert, Activity, Library, History, Settings.
- YouTube search through the official Data API using the user's own API key, with results played in-app through the official embedded player, and a persistent mini player that keeps playing across sections.
- A Paste tab that accepts one or many YouTube or Internet Archive links and downloads them as MP3 (320 kbps default) or MP4 (best up to 1080p default) into a user-chosen folder.
- A shared job queue (Activity) for downloads and conversions, with progress, cancel, retry, 2 concurrent jobs, and automatic pause and resume around connectivity loss.
- Self-updating yt-dlp so YouTube downloads keep working between app releases.
- Preset-based conversion of the user's own files (MP3 320, MP4 compatible, MP4 smaller 720p, Extract audio) that never modifies originals.
- A Library of files the app created, playable offline, with detection of missing files.
- A History timeline of searches, plays, downloads, conversions and failures, with replay, deletion, clearing and pausing.
- Clear offline and error messaging: History, Library and conversion work offline; online-only features explain themselves.
- Measurable startup and responsiveness targets.

Out of scope for v1: Internet Archive search, advanced conversion and trimming, channel or scheduled downloads, subtitles and chapters, user playlists and tags, importing existing folders, app auto-update, code signing and notarization, YouTube sign-in, global media keys and OS now-playing integration, Intel Macs, Linux, localization.

## Capabilities

### New Capabilities

- `app-shell`: Window, navigation, theming, keyboard shortcuts, and startup and responsiveness targets.
- `app-settings`: User preferences: YouTube API key, download folder, default formats, history pause, and tool version info.
- `youtube-search`: Searching YouTube through the official API, showing results, and handling quota and API key errors.
- `media-playback`: In-app playback of YouTube results and local files, including the persistent mini player.
- `media-downloads`: Turning pasted or selected YouTube and Internet Archive links into downloaded MP3 and MP4 files, including format choice, file naming and keeping the downloader current.
- `job-queue`: The shared Activity queue for downloads and conversions: ordering, concurrency, progress, cancel, retry, pause and resume.
- `file-conversion`: Converting user-supplied files with fixed presets without touching the originals.
- `media-library`: The catalog of files the app produced, offline playback entry point, and missing-file handling.
- `activity-history`: The timeline of user actions with replay, deletion, clearing and pausing.
- `connectivity`: Detecting offline state and explaining which features need internet.

### Modified Capabilities

None. No specs exist yet.

## Impact

- New codebase: Electron main process, preload bridge, React renderer, and worker processes for downloads and conversion.
- New dependencies: Electron, React, TypeScript, a SQLite binding, bundled ffmpeg, bundled yt-dlp and the JavaScript runtime it needs for YouTube (Deno).
- External services: YouTube Data API v3 (user-provided key, ~100 searches per day on the default quota), YouTube embedded player, Internet Archive metadata and download endpoints, yt-dlp release downloads for self-update.
- Downloading from YouTube conflicts with YouTube's Terms of Service and may put the user's API key at risk; this is an accepted personal-use risk, kept separate from the API path by design.
