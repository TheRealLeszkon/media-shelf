# Design

## Context

Greenfield repository. See proposal.md for motivation and scope, and the specs under `specs/` for required behavior. The stack is fixed: Electron, React, TypeScript, SQLite, bundled ffmpeg. Targets are macOS on Apple Silicon and Windows x64. Startup and responsiveness targets are in `specs/app-shell/spec.md`.

Two external constraints shape the design:

- **YouTube player error 153.** YouTube's embedded player requires an HTTP `Referer` identifying the embedding page. A packaged Electron app loaded from `file://` sends none, so the player fails only after packaging.
- **yt-dlp breaks when YouTube changes**, and current versions need an external JavaScript runtime (Deno) for full YouTube support. A bundled copy that never updates stops working within weeks.

## Goals / Non-Goals

**Goals:**
- The UI thread never runs downloads, conversion, file scanning or long queries.
- The packaged app behaves the same as the dev build for YouTube playback.
- One job pipeline serves downloads, Internet Archive fallback conversion, and user conversions.
- The data model supports History, Library and the queue surviving restarts from the first release, with versioned schema migrations.

**Non-Goals:**
- Hardware encoder detection on Windows (software x264 only in v1).
- Folder watching; missing files are detected on view.
- An app auto-updater or code signing (see proposal out-of-scope list).

## Decisions

### D1. Process layout

```
+-------------------+      typed IPC      +--------------------------+
| Renderer (React)  | <----- preload ---> | Main process             |
| sandboxed, no Node|                     | window, protocol, IPC,   |
| http://127.0.0.1  |                     | SQLite, settings, conn.  |
+-------------------+                     +-----------+--------------+
                                                      | MessagePort
                                          +-----------v--------------+
                                          | Job runner (utility proc)|
                                          | queue, IA HTTP downloads |
                                          +---+----------+-----------+
                                              | spawn    | spawn
                                          +---v----+ +---v----+
                                          | yt-dlp | | ffmpeg |
                                          | (+deno)| |        |
                                          +--------+ +--------+
```

- Renderer: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. All privileged calls go through a small, typed preload API.
- Main process: owns the window, the local origin server, the `media://` protocol, SQLite, settings, and connectivity state.
- Job runner: an Electron `utilityProcess`. It owns the queue scheduler (concurrency 2) and spawns yt-dlp and ffmpeg as child processes, parsing their progress output. If it crashes, the main process restarts it, and it reloads queue state from SQLite.
- *Alternative considered:* running jobs from the main process. Rejected because progress parsing and process management add avoidable work to the process that handles IPC and window events.

### D2. Serving the renderer from a loopback origin (Error 153)

- In production, the main process starts a minimal static file server bound to `127.0.0.1` only. It serves only the built renderer assets from inside the app bundle, with no directory listing and no paths outside that root.
- The window loads `http://127.0.0.1:<port>/`. The port is the first free entry from a fixed list (e.g. 47831, 47832, 47833), so the origin is stable in normal use. Persistent data lives in SQLite, so a fallback port loses nothing important.
- The page sets `Referrer-Policy: strict-origin-when-cross-origin`. The YouTube iframe uses `referrerpolicy="strict-origin-when-cross-origin"` and the IFrame API `origin` player variable set to the current origin.
- The server starts before window creation. This costs a few milliseconds, which is within the startup budget.
- *Alternatives considered:*
  - A custom `app://` scheme: Chromium does not send a `Referer` from non-http(s) origins, so error 153 would remain.
  - Injecting a `Referer` with `webRequest.onBeforeSendHeaders`: brittle across YouTube changes and misrepresents the client.

### D3. One persistent player element

- A single player host sits at the app root, outside section routing. It contains either the YouTube iframe or a native `<audio>`/`<video>` element.
- Whether it shows as the large player or the mini player is decided only by its CSS position and size, computed from layout anchors. Moving an iframe in the DOM reloads it, which would break the "continues without restarting" requirement in `specs/media-playback`.
- The YouTube IFrame API script loads lazily on first YouTube play, not at startup.

### D4. Local file access through a privileged `media://` scheme

- `media://` is registered as privileged (`standard`, `secure`, `stream`, `supportFetchAPI`) and handled with `protocol.handle`. It supports HTTP Range requests, so seeking works in local playback.
- It only serves files whose paths are recorded in the Library or the thumbnail cache, looked up by ID rather than by raw path.
- *Alternative considered:* serving local files from the loopback server. Rejected because any local process could request them.

### D5. Storage

- SQLite via a synchronous Node binding in the main process, with WAL mode. Tables:
  - `settings`
  - `library_items` (path, title, source, source_id, format, size, thumbnail_id, created_at, missing flag)
  - `history_entries` (type, payload JSON, created_at)
  - `jobs` (kind, input, options JSON, state, progress, error, output path, timestamps)
  - `search_cache` (normalized query, results JSON, fetched_at)
  - `thumbnails`
  - `schema_version`
- FTS5 indexes cover Library and History title search. Indexes on `created_at`, `type` and `state` meet the 50 ms search targets.
- Queries are short and indexed. Any query expected to exceed ~10 ms is paged.
- The API key is encrypted with Electron `safeStorage` before being stored.
- Thumbnails are downloaded once into the app data folder and served through `media://`, so History and Library render offline.

### D6. Bundled tools and yt-dlp self-update

- The installer bundles three binaries per platform, outside the asar archive:
  - ffmpeg and ffprobe: an LGPL build with libmp3lame, plus x264 if a GPL build is accepted for personal use.
  - The yt-dlp standalone binary.
  - Deno.
- On first run, yt-dlp is copied to the app data folder, which is writable. The app bundle may not be writable on macOS and is usually not writable under Program Files on Windows. All yt-dlp runs use the app data copy.
- Update check: at most once every 24 h while online, and on demand from Settings. The app runs the copy's self-update, or downloads the latest release binary and verifies its published SHA-256. Updates only swap the binary when no yt-dlp job is running; otherwise they wait until running jobs finish.
- Outdated-downloader detection: known extraction-failure patterns in yt-dlp's error output trigger one update and one retry per job.
- yt-dlp is always invoked with explicit paths to ffmpeg and Deno, so it never depends on the user's PATH.

### D7. Download and conversion pipeline

- **YouTube MP3:** yt-dlp extracts the best audio, then ffmpeg encodes MP3 at 320 or 192 kbps.
- **YouTube MP4:** yt-dlp selects the best H.264 video up to the chosen height plus the best AAC/M4A audio, and remuxes to MP4. If no H.264 stream exists at the needed height, ffmpeg re-encodes the result to H.264/AAC.
- **Internet Archive:** `https://archive.org/metadata/<id>` lists the item's files. The best file is chosen by format and size ranking. It is downloaded over HTTPS with Range-based resume. If the chosen file isn't MP3 or MP4, it goes through the same ffmpeg presets as user conversion, and the intermediate file is deleted.
- **User conversion presets:** ffmpeg with fixed arguments per preset. macOS uses `h264_videotoolbox`; Windows uses `libx264 -preset veryfast`. MP4 smaller scales to `min(720, source height)`.
- **Output naming:** work happens in a `.part` file in the destination folder. On success, the file is atomically renamed to a sanitized title, with a numbered suffix if the name is taken. Cancel or failure deletes the `.part` file.
- **Pause and resume:** pausing ends the process. Resuming reruns yt-dlp with `--continue` (or an HTTP Range request for Internet Archive), so partial data is reused.

### D8. Connectivity detection

- The main process holds an `online | offline` state.
- It switches to offline when any network request (API, download, update) fails with a connection-level error.
- While offline, it probes `https://www.gstatic.com/generate_204` every 5 s and switches back on the first success, which meets the 10 s target.
- The OS online and offline events only trigger an immediate probe. They are never trusted directly.
- The state is pushed to the renderer and the job runner. The job runner pauses network jobs and holds new ones as "waiting for connection".

### D9. YouTube search

- Each search calls `search.list` (type=video, 100 quota units), then `videos.list` for durations (1 unit).
- Results are cached in `search_cache` by normalized query, with a 24 h TTL by default.
- API errors are mapped to typed errors: quota exceeded, key invalid, key not configured, offline, and unknown. Each typed error has its own UI message.

### D10. Startup path

- The window is created with `show: false` and shown on `ready-to-show`, using a background color that matches the theme to avoid a white flash.
- The initial renderer bundle contains only the shell and the starting section. Other sections are code-split and loaded on first visit.
- The main process opens SQLite and loads settings before showing the window. The job runner, the yt-dlp update check and thumbnail fetching start after the first paint.
- `performance.mark` timestamps (process start, window shown, first input ready) are written to a `startup_metrics` table and shown in Settings.

### D11. Window chrome

- macOS uses `titleBarStyle: 'hiddenInset'`.
- Windows uses `titleBarStyle: 'hidden'` with `titleBarOverlay` colored to match the theme.
- `nativeTheme` drives light and dark mode, with live updates.

### D12. Packaging and testing

- electron-builder produces an arm64 DMG for macOS and a one-click NSIS installer for Windows x64. Binaries are placed in `extraResources`.
- Unit tests (Vitest) cover link parsing, file naming, error mapping, queue scheduling and Internet Archive file ranking.
- End-to-end tests (Playwright for Electron) run against the **packaged** app. They include a YouTube playback smoke test that asserts the player reaches the playing state, which guards D2.
- Performance checks script startup timing and long-task measurement on the reference machines.

## Risks / Trade-offs

- [YouTube ToS: downloading conflicts with YouTube's terms and could cause the user's API key to be revoked] → The Paste path never touches the API, and the key belongs to the user. Accepted personal-use risk.
- [yt-dlp outages between releases] → Daily self-update, plus update-and-retry on extraction failures. Settings shows the yt-dlp version and last update time.
- [Installer size: the default DMG measured 245 MiB, driven by ffmpeg (134 MB), Deno (84 MB) and yt-dlp (38 MB); the limit was raised from 200 MB to 300 MB on 2026-12-27] → A trimmed ffmpeg build (about 100 MB saved per platform) remains a later optimization.
- [YouTube tightens embed rules again] → The packaged playback smoke test detects it quickly. The player is isolated in D3, so a fix stays local.
- [Fixed-port collisions change the origin] → Fallback list. Persistent data is in SQLite, not web storage.
- [Synchronous SQLite in the main process could delay IPC] → Indexed queries, paging, and the 10 ms rule. Move the database to a worker if measurements show stalls.
- [Windows cold start is the hardest target] → Code splitting, deferred startup work, and measuring on a real mid-range Windows laptop early rather than at the end.
- [GPL x264 inside ffmpeg] → Acceptable for personal use. Revisit before any distribution.
- [Unsigned builds trigger Gatekeeper and SmartScreen warnings] → Documented first-run steps. Signing comes before sharing the app.

## Migration Plan

Not applicable: this is a new application. The database starts at schema version 1, and every later schema change ships as a numbered migration run at startup.

## Open Questions

- Search cache TTL: 24 h is assumed. A shorter TTL gives fresher results but uses more quota. This can be tuned later without changing specs or tasks.
- Exact fixed port numbers: any unregistered high ports work and can be picked during implementation.
