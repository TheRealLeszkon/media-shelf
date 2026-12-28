# media-shelf

A personal desktop app for macOS (Apple Silicon) and Windows that searches YouTube and plays results in-app with the official player, downloads MP3/MP4 from YouTube and Internet Archive links, converts your own media files, and keeps a local Library and History. Library, History and conversion work offline.

Built with Electron, React, TypeScript and SQLite (`node:sqlite`), with ffmpeg, yt-dlp and Deno bundled.

- What v1 does and why: [docs/decisions.md](docs/decisions.md)
- Behavior contract, design and tasks: [openspec/changes/build-media-shelf-v1/](openspec/changes/build-media-shelf-v1/)

## Development

Requires Node 24+.

```sh
npm install
npm run fetch-binaries   # ffmpeg, ffprobe, yt-dlp and Deno for this platform (≈250 MB)
npm run dev              # app with hot reload
npm run typecheck
npm test                 # unit tests (Vitest)
npm run test:e2e         # builds, then runs the Playwright Electron tests against the built app
npm run test:e2e:packaged  # also builds the unpacked app so the packaged-build tests run
```

Environment variables for tests:

- `MEDIA_SHELF_NETWORK_TESTS=1` runs tests that need the internet (real YouTube playback in the packaged app, real downloads).
- `MEDIA_SHELF_BIN_DIR=<dir>` points unit integration tests at the real binaries, for example `resources/bin/darwin-arm64`. Without it, those tests are skipped.

The e2e suite uses test-only `MEDIA_SHELF_TEST_*` variables (isolated user data, a local fixture server for the YouTube API and the connectivity probe). They are documented in `src/main/app/test-hooks.ts` and do nothing unless set.

## Bundled binaries

`scripts/fetch-binaries.mjs` downloads the versions pinned in `scripts/binaries.lock.json` and verifies the SHA-256 of every archive and extracted file. Binaries land in `resources/bin/<platform>-<arch>/` (not committed) and are copied into the app as `Resources/bin/`.

```sh
node scripts/fetch-binaries.mjs --platform darwin-arm64   # or win32-x64, or all
```

To bump a version, change its `url` and `sha256` in the lock file, set its file hashes to `null`, and run with `--platform all --update-lock`.

yt-dlp also updates itself at runtime: on first run it is copied into the app's data folder and checked for updates at most once a day.

## Packaging

```sh
npm run dist:mac   # dist/media-shelf-<version>-arm64.dmg
npm run dist:win   # dist/media-shelf Setup <version>.exe (run on Windows)
```

Installers are unsigned. Expect about 245 MB for the macOS DMG.

The app icon is `build/icon.svg`, rendered to `build/icon.png` (1024×1024); electron-builder generates the macOS and Windows icons from the PNG.

### First run of an unsigned build

- **macOS:** right-click the app and choose **Open**, then **Open** again. If macOS still blocks it, go to **System Settings → Privacy & Security** and click **Open Anyway**.
- **Windows:** when SmartScreen shows "Windows protected your PC", click **More info → Run anyway**.

## YouTube API key

Search uses your own YouTube Data API v3 key; none ships with the app.

1. In the Google Cloud console, create a project and enable **YouTube Data API v3**.
2. Under **APIs & Services → Credentials**, create an **API key**.
3. Paste it in the app under **Settings**.

The default quota allows about 100 searches a day; it resets at midnight Pacific time. Paste-tab downloads never use the key.

## Where data lives

Everything is stored locally in the app's user data folder (`~/Library/Application Support/media-shelf` on macOS, `%APPDATA%\media-shelf` on Windows): the SQLite database (settings, Library, History, queue), cached thumbnails, and the self-updating yt-dlp copy. The API key is encrypted with the operating system's keychain via Electron `safeStorage`.
