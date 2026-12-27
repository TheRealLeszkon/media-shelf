# Tasks

## 1. Project scaffolding and packaging

- [x] 1.1 Scaffold the Electron + React + TypeScript project with separate main, preload, renderer and job-runner entry points; verify `npm run dev` opens an empty window and `npm run typecheck` passes
- [x] 1.2 Configure Vitest for unit tests and Playwright for Electron end-to-end tests; verify one placeholder test of each kind passes
- [ ] 1.3 Configure electron-builder for an arm64 DMG and a one-click Windows x64 NSIS installer; verify both installers build and the installed app launches on each platform
- [ ] 1.4 Add the per-platform ffmpeg/ffprobe, yt-dlp and Deno binaries as extra resources with a script that fetches pinned versions and checks SHA-256; verify the packaged app can run each binary's `--version` and record the installer sizes against the 200 MB limit
- [ ] 1.5 Write README setup notes covering dev commands, how binaries are fetched, and the unsigned first-run steps on macOS and Windows; verify the commands in the README run as written

## 2. App shell, security and startup

- [ ] 2.1 Lock down the renderer (context isolation, sandbox, no Node integration) and add a typed preload IPC bridge; verify with a unit test of the bridge contract and an e2e check that `require` is undefined in the renderer
- [ ] 2.2 Implement the production loopback static server bound to 127.0.0.1 with the fixed-port fallback list and `Referrer-Policy: strict-origin-when-cross-origin`; verify with unit tests for path traversal rejection and port fallback, and an e2e check that the packaged window loads from `http://127.0.0.1`
- [ ] 2.3 Create the window with native chrome (hiddenInset on macOS, titleBarOverlay on Windows), `show: false` until ready-to-show, and a theme-matched background; verify visually on both platforms with no white flash
- [ ] 2.4 Build the sidebar with Search, Paste, Convert, Activity, Library, History and Settings, code-split sections, and the current-section highlight; verify with an e2e test that each sidebar item shows its section
- [ ] 2.5 Implement dark-first light/dark theming driven by the system appearance with live switching; verify by toggling the OS appearance with the app open
- [ ] 2.6 Implement the keyboard shortcuts (Cmd/Ctrl+K, Space outside text fields); verify with e2e tests including Space typed into the search box
- [ ] 2.7 Record startup marks (launch, window shown, input ready) to SQLite and show the latest values in Settings; verify the values appear after a launch

## 3. Storage and settings

- [ ] 3.1 Add SQLite (WAL) with versioned migrations and the schema from design D5, including FTS5 indexes; verify with unit tests that migrations run on an empty database and are idempotent
- [ ] 3.2 Implement the settings store with persistence across restarts and safeStorage encryption for the API key; verify with unit tests and an e2e restart test that the download folder setting persists
- [ ] 3.3 Build the Settings section: API key entry with instructions and validation (deferred when offline), download folder picker with writability check, default formats, pause history and the tool info panel; verify each scenario in `specs/app-settings/spec.md` with e2e or unit tests

## 4. Connectivity

- [ ] 4.1 Implement the main-process online/offline state from request failures, 5 s probing while offline, and OS events as probe triggers, broadcast to renderer and job runner; verify with unit tests using a fake network for the Wi-Fi-without-internet and restore-within-10s scenarios
- [ ] 4.2 Add the sidebar Offline indicator and the offline starting-section rule (Library when offline at startup); verify with e2e tests run with networking blocked

## 5. YouTube search

- [ ] 5.1 Implement the search client (`search.list` + `videos.list`), typed error mapping (quota, invalid key, no key, offline, unknown) and the 24 h search cache; verify with unit tests against recorded API responses for each error and for a cache hit
- [ ] 5.2 Build the Search section: focused search box, result list with thumbnail, title, channel and duration, no-results state, and messages for no key, quota, invalid key and offline (Try again / Open Library); verify each scenario in `specs/youtube-search/spec.md` and that results render within 150 ms of the response

## 6. Playback

- [ ] 6.1 Implement the single root-level player host that switches between large and mini layouts by position only, with a lazily loaded YouTube IFrame API using the referrer policy and `origin` player variable; verify with an e2e test that switching sections during playback does not reload the iframe
- [ ] 6.2 Add the mini player controls (play/pause, title, expand back to the originating section, close) and single-active-player behavior; verify each scenario in `specs/media-playback/spec.md`
- [ ] 6.3 Register the privileged `media://` protocol with Range support that serves only Library files and cached thumbnails by ID, and play local files in the same player host; verify with unit tests that unknown IDs are refused and an e2e test that seeking works offline
- [ ] 6.4 Handle non-embeddable videos (Open in browser) and connection loss during YouTube playback; verify by playing a known non-embeddable video and by blocking the network mid-playback
- [ ] 6.5 Add the packaged-build YouTube playback smoke test asserting the player reaches the playing state on macOS and Windows; verify it passes on both installers

## 7. Job queue

- [ ] 7.1 Implement the job runner utility process with the persisted queue, concurrency of 2, state machine (waiting, waiting for connection, running, paused, completed, failed, cancelled), and crash restart that reloads from SQLite; verify with unit tests for scheduling order, concurrency and state transitions
- [ ] 7.2 Implement cancel (removing `.part` files), retry with the same settings, pause/resume on connectivity changes, restart recovery, and "Clear finished"; verify each scenario in `specs/job-queue/spec.md` with unit tests and an e2e quit-and-reopen test
- [ ] 7.3 Build the Activity section with progress, speed and time remaining (updated at least once per second), and the quit confirmation when jobs are running; verify in e2e tests with a fake job that the UI never blocks longer than 50 ms during progress updates

## 8. Downloads

- [ ] 8.1 Implement link parsing for YouTube watch, youtu.be, Shorts and playlist links and Internet Archive item and file links, plus duplicate detection; verify with a unit test table that covers every recognised form and invalid input
- [ ] 8.2 Implement output naming: cross-platform filename sanitizing, `.part` work files, atomic rename and numbered suffixes; verify with unit tests including collisions and characters invalid on Windows
- [ ] 8.3 Implement the yt-dlp runner for MP3 (320/192) and MP4 (H.264/AAC up to the chosen height, re-encoding when needed) with explicit ffmpeg and Deno paths and progress parsing; verify by downloading a short public test video in both formats and checking codec, bitrate and resolution with ffprobe
- [ ] 8.4 Implement yt-dlp first-run copy to app data, the daily and manual update check with SHA-256 verification, waiting for idle before swapping, and update-and-retry-once on extraction failures; verify with unit tests that use a fake release feed and a simulated extraction error
- [ ] 8.5 Implement the Internet Archive metadata fetch, file ranking and preselection, Range-resumable HTTP download, and fallback conversion through the ffmpeg presets; verify with unit tests against recorded metadata and an e2e download of a small public-domain item
- [ ] 8.6 Map download failures to plain messages (unavailable or private, age-restricted or members-only, folder unavailable, unknown); verify with unit tests against recorded yt-dlp error output
- [ ] 8.7 Build the Paste tab: multi-line input, the paste shortcut, the remembered MP3/MP4 switch, the playlist prompt with video count, the Internet Archive file picker, unrecognised-line feedback and offline queuing; verify each scenario in `specs/media-downloads/spec.md`
- [ ] 8.8 Wire the Download button on search results into the queue with the default format; verify with an e2e test that a queued result appears in Activity
- [ ] 8.9 Add completed downloads to the Library with thumbnail caching; verify the Library entry and cached thumbnail after a download

## 9. Conversion

- [ ] 9.1 Implement the four ffmpeg presets (VideoToolbox on macOS, libx264 veryfast on Windows), the no-upscale rule and preset availability for audio-only inputs, using ffprobe; verify with unit tests on argument building and conversions of sample files checked with ffprobe
- [ ] 9.2 Build the Convert section: drag and drop and file picker, unsupported-file rejection, preset choice, download folder or next-to-original output with the no-overwrite rule and the unwritable-folder message; verify each scenario in `specs/file-conversion/spec.md`, including that originals keep their checksum
- [ ] 9.3 Add conversion outputs to the Library as "Local file"; verify with an e2e conversion run with networking blocked

## 10. Library

- [ ] 10.1 Build the Library section with a virtualized list, empty state, text search, Audio/Video filter and sorting; verify with a seeded 10,000-item database that search returns within 50 ms and scrolling holds 60 fps
- [ ] 10.2 Implement Play, Show in Finder/Explorer, and Delete file with confirmation (to Trash or Recycle Bin); verify with e2e tests on both platforms
- [ ] 10.3 Implement missing-file detection for rows on screen, Locate…, and Remove from library; verify by moving a file outside the app and checking Missing, Locate and Remove behave as specified

## 11. History

- [ ] 11.1 Record searches, plays, completed and failed downloads and conversions while history is not paused; verify with unit tests that each action writes the expected entry and nothing is written while paused
- [ ] 11.2 Build the History section: day grouping, type filter, text search, repeat actions (re-search, replay, Retry), delete entry, Clear all with confirmation and the paused notice; verify each scenario in `specs/activity-history/spec.md`, including 50 ms search over 10,000 entries and that Library is untouched after Clear all

## 12. Integration and performance verification

- [ ] 12.1 Run a full offline session on both platforms (start offline, browse Library, play a file, convert, search History, queue links, reconnect and see downloads start); verify every step in `specs/connectivity/spec.md` passes
- [ ] 12.2 Measure cold start, warm start, window-visible time, interaction latency, long tasks during a running conversion plus download, and idle memory on the reference Mac and Windows laptop; verify every target in `specs/app-shell/spec.md` is met and record the numbers in the README
- [ ] 12.3 Run `openspec validate build-media-shelf-v1 --strict` and the full unit and packaged e2e suites on both platforms; verify all pass

## Workflow follow-up

- Run `openspec-verify-change` against the implementation before archiving.
- Archive the change so its specs become the project's baseline.
