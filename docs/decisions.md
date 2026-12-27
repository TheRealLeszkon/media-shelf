# media-shelf: v1 decisions

Decisions made while planning v1 (2026-12-27). The full behavior contract, technical design and task list live in the OpenSpec change `openspec/changes/build-media-shelf-v1/`; this file is the short version.

## Stack

- Electron, React, TypeScript, SQLite, with ffmpeg, yt-dlp and Deno (the JavaScript runtime yt-dlp needs for YouTube) bundled. Fixed; reopen only for a blocker.
- Platforms: macOS on Apple Silicon (arm64 DMG) and Windows x64 (one-click NSIS installer). One installer per platform, no extra tools to install.
- Process layout: sandboxed React renderer, main process (window, SQLite, settings, connectivity), and a job-runner utility process that spawns yt-dlp and ffmpeg. Nothing heavy runs in the UI.
- **YouTube Error 153:** the packaged app is served from `http://127.0.0.1:<fixed port>` instead of `file://`, with `Referrer-Policy: strict-origin-when-cross-origin`, the same `referrerpolicy` on the iframe, and the player's `origin` set to match. A smoke test against the packaged build checks playback on both platforms.
- Local files and cached thumbnails are served through a restricted `media://` scheme that only serves Library items by ID.
- The user enters their own YouTube Data API key in Settings (encrypted locally). No built-in key.

### Performance targets

Reference hardware: an M1-class Mac and a mid-range Windows laptop with an SSD.

| Metric | Target |
|---|---|
| Window visible | ≤ 0.5 s |
| Cold start to usable | ≤ 1.5 s macOS, ≤ 2.5 s Windows |
| Warm start to usable | ≤ 1.0 s |
| Feedback to click or keypress | ≤ 100 ms at p95 |
| Longest UI block during jobs | ≤ 50 ms |
| Scrolling 10,000 items | 60 fps |
| Library or History search over 10,000 rows | ≤ 50 ms |
| Results shown after API response | ≤ 150 ms |
| Idle memory, all processes | ≤ 300 MB |
| Installer size | ≤ 300 MB (raised from 200 MB on 2026-12-27 after measuring a 245 MiB DMG) |

## Look and feel

- Native-feeling and dark-first; follows the system light or dark appearance and switches live.
- Native window controls: inset traffic lights on macOS, title-bar overlay controls on Windows.
- One accent color, restrained palette, the player as the visual focus.
- Sidebar: Search, Paste, Convert, Activity, Library, History, Settings.
- Shortcuts: Cmd/Ctrl+K focuses search, Space plays or pauses outside text fields, paste on the Paste tab adds links.

## Main flow

- Opens on Search with the search box focused. Opens on Library instead if there's no internet at startup.
- Clicking a result plays it with YouTube's official embedded player in a large player above the results.
- Leaving Search keeps the media playing, without restarting, in a mini player docked at the bottom. The player stays in one place on the page and is only repositioned with CSS.
- Each result has a Download button that adds it to the shared queue in the default format.
- Search results are cached for 24 h to save quota (about 100 searches a day on the default quota).

## Downloads

- **Paste tab:** paste one or many YouTube or Internet Archive links, one per line. Playlist links ask "Just this video, or all N?". Lines that aren't links are reported; duplicates already in the queue are skipped.
- **Formats:** MP3 320 kbps by default (192 optional); MP4 with H.264 and AAC, best quality up to 1080p by default. The last format used is remembered.
- **Queue (Activity tab):** shared by downloads and conversions; up to 2 jobs at once; progress, speed and time left; Cancel (removes partial files) and Retry; survives quitting; asks before quitting with jobs running.
- **Files:** saved to any user-chosen download folder (default: system Downloads), named after the title, never overwritten (a numbered suffix is added instead).
- **yt-dlp:** bundled, copied to a writable app-data folder, updated in the background at most once a day, and on an extraction failure it updates and retries the job once.
- The Paste tab never calls the YouTube API.
- **Internet Archive:** links only (no Archive search in v1). The app lists the item's files with the best MP3 or MP4 preselected, and converts other formats with ffmpeg if needed.
- **Conversion of your own files:** drag and drop, four presets (MP3 320, MP4 compatible, MP4 smaller at 720p max, Extract audio), output to the download folder or next to the original, and originals are never modified.

## History and Library

- **Library is what's on disk:** every file the app downloaded or converted, with thumbnail, title, format, size, date and source. Plays offline, with search, Audio/Video filter and sorting, Show in Finder/Explorer, and Delete file (to Trash/Recycle Bin, after confirmation). Files moved or deleted outside the app show as Missing with Locate… and Remove from library.
- **History is what you did:** a timeline grouped by day of searches, plays, downloads, conversions and failures. Clicking an entry repeats it (re-search, replay, Retry). Delete entries, clear all, or pause recording.
- Deleting history never deletes files. Both work fully offline, with thumbnails cached locally, and History is kept until cleared.

## Offline behavior

- Offline is detected from real request failures (not just the OS signal) and shown as an "Offline" indicator in the sidebar.
- Sections that need internet stay reachable and explain themselves (Try again / Open Library).
- Links pasted offline wait as "waiting for connection"; running downloads pause and resume automatically.
- Separate messages for: offline, YouTube daily limit reached (resets at midnight Pacific), invalid API key, video unavailable, age-restricted video, and download folder unavailable.

## Out of v1

| Left out | When |
|---|---|
| Internet Archive search | First addition after v1 |
| Advanced conversion options and trimming | Later |
| Channel downloads, scheduled re-checks, subtitles, chapters | Later |
| User playlists, tags, collections | Later |
| Importing or watching existing folders | Later |
| App auto-updater | Later |
| Code signing and notarization | Before sharing the app with anyone |
| Signing in to YouTube (so no age-restricted or members-only downloads) | Probably never |
| Global media keys and OS Now Playing integration | Later |
| Intel Macs, Linux, localization | Later |

## Open risks

1. **YouTube terms of service:** downloading from YouTube breaks its terms; the realistic consequence is losing the API key. Mitigated by keeping Paste off the API and using the user's own key. Copyright on downloads is the user's responsibility.
2. **yt-dlp breakage:** YouTube changes will still break downloads between yt-dlp releases. Self-update shortens outages but can't prevent them.
3. **Installer size:** the limit is now 300 MB; the macOS DMG measured 245 MiB. A trimmed ffmpeg build (about 100 MB saved per platform) is the lever if it ever matters.
4. **YouTube quota:** about 100 searches a day; caching and a clear limit message soften it.
5. **Error 153 fix depends on YouTube's current rules:** the packaged playback smoke test catches regressions.
6. **Unsigned installers:** Gatekeeper and SmartScreen warn on first launch; fine for personal use, blocks sharing.
7. **Windows startup is the hardest target:** measure early on a real mid-range Windows laptop.
8. **ffmpeg license:** a GPL build (x264) is fine for personal use; revisit before distributing.
9. **Link parsing edge cases:** youtu.be, `?list=`, Shorts and archive.org item vs. file links need thorough tests.

## Small open questions

- Search cache lifetime (24 h assumed).
- Exact fixed port numbers for the local server.
