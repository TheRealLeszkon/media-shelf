# Spec Delta

## Purpose

Catalogs the files the app has downloaded or converted, lets the user find, play and manage them offline, and flags files that were moved or deleted outside the app.

## ADDED Requirements

### Requirement: Library lists app-created files
The Library SHALL list every file the app downloaded or converted, showing thumbnail, title, format, size, date added and source (YouTube, Internet Archive or Local file). Files the app did not create SHALL NOT appear.

#### Scenario: Viewing the Library
- **WHEN** the user opens Library after downloading two files and converting one
- **THEN** all three files are listed with their thumbnail, title, format, size, date and source

#### Scenario: Empty Library
- **WHEN** the user opens Library before creating any files
- **THEN** an empty state explains that downloads and conversions will appear here, with links to Search and Paste

### Requirement: Find files
The Library SHALL support text search over titles, a filter for All, Audio or Video, and sorting by date added, title or size. Search over 10,000 entries SHALL return results within 50 ms.

#### Scenario: Filtering audio
- **WHEN** the user selects the Audio filter and types "beats"
- **THEN** only audio files with "beats" in the title are listed

### Requirement: Library works offline
The Library SHALL be fully usable without an internet connection, including thumbnails, search, playback and file actions.

#### Scenario: Offline browsing
- **WHEN** the user opens Library with no internet connection
- **THEN** all entries display with their thumbnails and can be played

### Requirement: File actions
Each Library entry SHALL offer Play, Show in Finder on macOS or Show in Explorer on Windows, and Delete file. Delete file SHALL ask for confirmation and then delete the file from disk and remove the entry.

#### Scenario: Deleting a file
- **WHEN** the user clicks Delete file on an entry and confirms
- **THEN** the file is moved to the system Trash or Recycle Bin and the entry is removed from the Library

### Requirement: Missing file detection
When a listed file no longer exists at its recorded location, its entry SHALL show as Missing, with Locate… to choose its new location and Remove from library to remove only the entry. Checking SHALL NOT slow down opening or scrolling the Library.

#### Scenario: File moved outside the app
- **WHEN** the user moves a downloaded file to another folder in Finder and then opens Library
- **THEN** the entry shows as Missing with Locate… and Remove from library actions

#### Scenario: Locating a moved file
- **WHEN** the user clicks Locate… on a missing entry and picks the file in its new folder
- **THEN** the entry is no longer missing and plays from the new location

### Requirement: History is independent of the Library
Removing History entries SHALL NOT remove Library entries or files, and removing a Library entry SHALL NOT remove History entries.

#### Scenario: Clearing history
- **WHEN** the user clears all History
- **THEN** every Library entry and file is still present
