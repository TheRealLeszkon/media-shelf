# Spec Delta

## Purpose

Plays YouTube results through the official embedded player and local files from the Library inside the app, with a mini player that keeps playback going while the user moves between sections.

## ADDED Requirements

### Requirement: YouTube playback with the official player
The app SHALL play YouTube videos only through YouTube's official embedded player, in a large player area above the search results.

#### Scenario: Playing a result
- **WHEN** the user clicks Play on a search result
- **THEN** the video starts in the player above the results, and the results stay listed below

### Requirement: Playback works in the installed app
YouTube playback SHALL work in the installed, packaged app on both macOS and Windows, not only in development builds, and SHALL NOT fail with YouTube player error 153.

#### Scenario: Packaged build playback
- **WHEN** the user plays a publicly embeddable video in the installed app on macOS or Windows
- **THEN** the video plays and no "Error 153" message appears

### Requirement: Non-embeddable video message
When a YouTube video cannot be played in embedded players, the app SHALL say the video can't be played in the app and offer to open it in the browser.

#### Scenario: Embedding disabled
- **WHEN** the user plays a video whose owner disabled embedding
- **THEN** the player area shows that the video can't be played here, with an "Open in browser" action

### Requirement: Local file playback
The app SHALL play audio and video files from the Library inside the app, without an internet connection.

#### Scenario: Offline local playback
- **WHEN** the user plays an MP3 from the Library with no internet connection
- **THEN** the file plays in the app

### Requirement: Persistent mini player
When the user leaves the section where playback started, the current media SHALL keep playing without restarting, in a mini player docked at the bottom of the window, with play/pause, title, a button to return to the full player and a close button.

#### Scenario: Leaving Search while a video plays
- **WHEN** a YouTube video is playing and the user switches to Activity
- **THEN** the video continues from the same position in the mini player without reloading

#### Scenario: Returning to the full player
- **WHEN** the user clicks the mini player's expand button
- **THEN** the app returns to the section where playback started and the media continues in the large player without restarting

#### Scenario: Closing the mini player
- **WHEN** the user clicks the mini player's close button
- **THEN** playback stops and the mini player disappears

### Requirement: Single active player
Starting playback of a new item SHALL stop the item currently playing.

#### Scenario: Playing a local file while a video plays
- **WHEN** a YouTube video is playing in the mini player and the user plays a file from the Library
- **THEN** the YouTube video stops and the Library file plays

### Requirement: Connection loss during YouTube playback
When the internet connection is lost while a YouTube video is playing, the player SHALL show that the connection was lost and that playback will resume when the app is back online.

#### Scenario: Network drops mid-video
- **WHEN** the connection drops while a YouTube video plays
- **THEN** the player shows the lost-connection message
