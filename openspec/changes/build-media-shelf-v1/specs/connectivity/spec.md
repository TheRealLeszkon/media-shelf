# Spec Delta

## Purpose

Detects whether the app can actually reach the internet and tells the user clearly which features need a connection, so offline use is predictable rather than a string of errors.

## ADDED Requirements

### Requirement: Real connectivity detection
The app SHALL treat itself as offline when its network requests fail for lack of connectivity, even if the operating system reports a network connection, and SHALL treat itself as online again once a request succeeds.

#### Scenario: Wi-Fi without internet
- **WHEN** the computer is on a Wi-Fi network that has no internet access and a search request fails to connect
- **THEN** the app switches to its offline state

#### Scenario: Connection restored
- **WHEN** the app is offline and a connectivity check succeeds
- **THEN** the app switches back to its online state within 10 seconds of the connection returning

### Requirement: Offline indicator
While offline, the app SHALL show an "Offline" indicator at the bottom of the sidebar, and SHALL remove it when back online.

#### Scenario: Going offline
- **WHEN** the app detects that it is offline
- **THEN** an "Offline" indicator appears in the sidebar

### Requirement: Online-only features explain themselves
Sections and actions that need the internet (Search, YouTube playback and downloads) SHALL remain reachable while offline and SHALL explain that they need an internet connection, instead of being disabled without explanation or showing raw errors.

#### Scenario: Opening Paste offline
- **WHEN** the user opens Paste while offline
- **THEN** the tab works and says links will download when the app is back online

### Requirement: Offline features keep working
Library, History, local playback and conversion SHALL work fully while offline.

#### Scenario: Full offline session
- **WHEN** the user starts the app with no connection, browses Library, plays a file, converts a file and searches History
- **THEN** every one of those actions succeeds

### Requirement: Distinct error messages
Messages for being offline SHALL be distinct from messages for the YouTube daily limit, an invalid API key, an unavailable video, and an unavailable download folder.

#### Scenario: Unplugged download drive
- **WHEN** the download folder is on an external drive that has been unplugged and a download starts
- **THEN** the job fails with a message that the download folder isn't available, not an offline message
