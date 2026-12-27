# Spec Delta

## Purpose

Turns YouTube and Internet Archive links into MP3 and MP4 files in the user's download folder, from the Paste tab or from search results, and keeps the downloader working as YouTube changes.

## ADDED Requirements

### Requirement: Paste one or many links
The Paste tab SHALL accept one or more links separated by new lines, and SHALL add each recognised link to the download queue in the selected format when the user adds them.

#### Scenario: Pasting several links
- **WHEN** the user pastes three YouTube links on separate lines and clicks Add
- **THEN** three download jobs appear in the queue in the selected format

#### Scenario: Paste shortcut on the Paste tab
- **WHEN** the Paste tab is open, no text field is focused, and the user presses Cmd+V or Ctrl+V with links on the clipboard
- **THEN** the links are added to the input, ready to be added to the queue

### Requirement: Recognised link formats
The app SHALL recognise YouTube watch, short (youtu.be), Shorts and playlist links, and Internet Archive item and file links. Lines that are not recognised SHALL be reported back without blocking the recognised ones.

#### Scenario: Mixed input
- **WHEN** the user adds a youtu.be link, an archive.org item link and the text "hello"
- **THEN** two jobs are queued and the app reports that "hello" is not a supported link

#### Scenario: Duplicate link already queued
- **WHEN** the user adds a link that is already waiting or downloading in the queue in the same format
- **THEN** no duplicate job is created and the app says it is already queued

### Requirement: Playlist choice
When a YouTube link refers to a playlist, the app SHALL ask whether to download just the linked video or all videos in the playlist, showing the playlist's video count.

#### Scenario: Watch link inside a playlist
- **WHEN** the user adds a link that points to a video within a playlist of 24 videos
- **THEN** the app asks "Just this video, or all 24?" and queues according to the answer

### Requirement: Download formats and quality
Each download SHALL be produced as either MP3 at the chosen bitrate (320 kbps by default, 192 kbps optional) or MP4 at the best available quality up to the chosen maximum resolution (1080p by default). MP4 files SHALL contain H.264 video and AAC audio.

#### Scenario: MP3 download
- **WHEN** a YouTube video is downloaded as MP3 with default settings
- **THEN** a 320 kbps MP3 file is saved

#### Scenario: Source above maximum resolution
- **WHEN** a 4K video is downloaded as MP4 with a 1080p maximum
- **THEN** the saved MP4 is 1080p

### Requirement: File naming without overwriting
Downloaded files SHALL be saved in the download folder and named after the media title, with characters invalid on either platform replaced, and SHALL NOT overwrite an existing file: a numbered suffix SHALL be added instead.

#### Scenario: Name collision
- **WHEN** "Song A.mp3" already exists in the download folder and the same video is downloaded as MP3 again
- **THEN** the new file is saved as "Song A (2).mp3" and the original file is unchanged

### Requirement: Internet Archive file selection
For an Internet Archive item link, the app SHALL list the item's audio and video files and preselect the best MP3 or MP4 files for the selected format. The user SHALL be able to change the selection before queuing.

#### Scenario: Album item
- **WHEN** the user adds an archive.org album item with MP3 and FLAC versions of each track, with MP3 selected
- **THEN** the MP3 tracks are preselected and the FLAC files are not

### Requirement: Internet Archive fallback conversion
When an Internet Archive item has no file in the selected format, the app SHALL download the best available audio or video file and convert it to the selected format.

#### Scenario: FLAC-only item as MP3
- **WHEN** the user queues an archive.org item that only has FLAC audio, with MP3 selected
- **THEN** the FLAC is downloaded, converted to MP3, and only the MP3 is kept in the download folder

### Requirement: Paste does not use the YouTube API
Adding and downloading links from the Paste tab SHALL NOT call the YouTube Data API or use the user's API key.

#### Scenario: Paste without an API key
- **WHEN** no YouTube API key is configured and the user downloads a pasted YouTube link
- **THEN** the download works

### Requirement: Downloader stays current
The app SHALL check for a newer version of its YouTube downloader at most once a day while online and install it in the background without interrupting running jobs.

#### Scenario: Daily update
- **WHEN** the app is online and more than a day has passed since the last check
- **THEN** the app checks for and installs any newer downloader version, and Settings shows the new version

### Requirement: Update and retry on outdated downloader
When a YouTube download fails in a way that indicates the downloader is outdated, the app SHALL update the downloader and retry that job once automatically before reporting failure.

#### Scenario: Extraction fails after a YouTube change
- **WHEN** a YouTube download fails with an extraction error and a newer downloader version is available
- **THEN** the app updates the downloader and retries the job once

### Requirement: Plain failure messages
Failed downloads SHALL show a plain-language reason, distinguishing at least: video unavailable or private, age-restricted or members-only, download folder unavailable, and unknown errors.

#### Scenario: Private video
- **WHEN** the user queues a link to a private video
- **THEN** the job fails with "This video isn't available for download"

#### Scenario: Age-restricted video
- **WHEN** the user queues an age-restricted video
- **THEN** the job fails with a message that age-restricted videos can't be downloaded without signing in, which v1 does not support

### Requirement: Completed downloads enter the Library
Each successfully downloaded file SHALL be added to the Library with its title, source, format, size and thumbnail.

#### Scenario: Download completes
- **WHEN** a download finishes successfully
- **THEN** the file appears in the Library with its source shown as YouTube or Internet Archive
