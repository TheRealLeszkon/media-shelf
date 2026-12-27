# Spec Delta

## Purpose

Lets the user configure the app: their YouTube API key, where files are saved, default download formats and history recording, and see which versions of the bundled tools are in use.

## ADDED Requirements

### Requirement: User-provided YouTube API key
The app SHALL let the user enter, replace and remove their own YouTube Data API key in Settings, SHALL store it only on the local machine, and SHALL NOT ship with a built-in key. Settings SHALL include short instructions for obtaining a key.

#### Scenario: Saving a key
- **WHEN** the user pastes an API key into Settings and saves it
- **THEN** the key is stored locally and YouTube search becomes available

#### Scenario: No key configured
- **WHEN** the user opens Search and no API key has been saved
- **THEN** Search shows a message explaining that a YouTube API key is needed, with a link to Settings and the key instructions

### Requirement: API key validation
When the user saves an API key, the app SHALL check it with the YouTube API if online and SHALL report whether it is valid.

#### Scenario: Invalid key
- **WHEN** the user saves a key that YouTube rejects
- **THEN** Settings shows that the key is invalid and Search remains unavailable

#### Scenario: Saving a key while offline
- **WHEN** the user saves a key with no internet connection
- **THEN** the key is stored and Settings says it will be checked when the app is back online

### Requirement: Download folder
The app SHALL let the user choose any writable folder as the download folder through the system folder picker. Downloads and conversion outputs saved to the download folder SHALL be written there. Before the user chooses, the default SHALL be the system Downloads folder.

#### Scenario: Choosing a folder
- **WHEN** the user picks a folder on an external drive in Settings
- **THEN** new downloads are saved to that folder

#### Scenario: Choosing a read-only folder
- **WHEN** the user picks a folder the app cannot write to
- **THEN** Settings rejects it with a message and keeps the previous folder

### Requirement: Default download formats
The app SHALL store the default download format (MP3 or MP4), the MP3 quality (320 kbps by default, 192 kbps optional) and the MP4 maximum resolution (1080p by default, lower resolutions optional), and SHALL update the default format to the last format the user chose when adding downloads.

#### Scenario: Remembered format
- **WHEN** the user adds a batch of links as MP4 and later opens the Paste tab again
- **THEN** MP4 is preselected

### Requirement: History pause setting
Settings SHALL include a control to pause and resume history recording, reflecting the same state as the pause control in History.

#### Scenario: Pausing from Settings
- **WHEN** the user turns on "Pause history" in Settings
- **THEN** new actions are not recorded in History until it is turned off

### Requirement: Bundled tool information
Settings SHALL show the versions of the bundled yt-dlp and ffmpeg and the time yt-dlp was last updated, and SHALL offer a manual "Check for yt-dlp update" action.

#### Scenario: Manual update check
- **WHEN** the user clicks "Check for yt-dlp update" while online and a newer version exists
- **THEN** yt-dlp is updated and Settings shows the new version and update time

### Requirement: Settings persist across restarts
All settings SHALL persist across app restarts.

#### Scenario: Restart keeps settings
- **WHEN** the user changes the download folder and restarts the app
- **THEN** the changed folder is still selected
