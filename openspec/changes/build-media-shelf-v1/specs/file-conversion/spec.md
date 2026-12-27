# Spec Delta

## Purpose

Converts the user's own audio and video files with a small set of presets, fully offline, without ever modifying the original files.

## ADDED Requirements

### Requirement: Add files to convert
The Convert section SHALL accept one or more files by drag and drop or through a file picker, and SHALL list each with its name and size.

#### Scenario: Dropping files
- **WHEN** the user drops two video files onto the Convert section
- **THEN** both files are listed with their names and sizes

#### Scenario: Unsupported file
- **WHEN** the user adds a file that contains no readable audio or video
- **THEN** the file is rejected with a message naming it, and other added files remain listed

### Requirement: Conversion presets
The user SHALL choose one preset for the listed files: MP3 320 (320 kbps MP3 audio), MP4 compatible (H.264 video and AAC audio at the source resolution), MP4 smaller (H.264 and AAC scaled down to at most 720p) or Extract audio (MP3 320 from a video's audio track).

#### Scenario: MP4 smaller from 4K
- **WHEN** a 4K video is converted with MP4 smaller
- **THEN** the output is an MP4 at 720p with H.264 video and AAC audio

#### Scenario: MP4 smaller from a small video
- **WHEN** a 480p video is converted with MP4 smaller
- **THEN** the output keeps 480p and is not scaled up

#### Scenario: Extract audio from an audio-only file
- **WHEN** the user applies Extract audio or MP4 compatible to an audio-only file
- **THEN** that preset is shown as unavailable for that file

### Requirement: Output location
Outputs SHALL be saved to the download folder by default, with an option to save next to the original file instead. Output names SHALL follow the same no-overwrite rule as downloads.

#### Scenario: Save next to original
- **WHEN** the user chooses "Next to original" and converts "/Videos/trip.mov" to MP4 compatible
- **THEN** the output is saved as "/Videos/trip.mp4", or with a numbered suffix if that name exists

#### Scenario: Original folder not writable
- **WHEN** "Next to original" is chosen and the original's folder is not writable
- **THEN** the job fails with a message that the folder can't be written to and suggests saving to the download folder

### Requirement: Originals are never modified
Conversion SHALL NOT modify, move, rename or delete the original file.

#### Scenario: Same-format conversion
- **WHEN** the user converts "song.mp3" with MP3 320 and saves next to the original
- **THEN** a new file "song (2).mp3" is created and "song.mp3" is unchanged

### Requirement: Conversions use the shared queue
Each file being converted SHALL become one job in the Activity queue.

#### Scenario: Starting a conversion
- **WHEN** the user clicks Convert with three files listed
- **THEN** three conversion jobs are added to the Activity queue

### Requirement: Conversion works offline
Conversion SHALL work without an internet connection.

#### Scenario: Converting offline
- **WHEN** the user converts a file with no internet connection
- **THEN** the conversion completes normally

### Requirement: Converted files enter the Library
Each successful conversion output SHALL be added to the Library with its source shown as a local file.

#### Scenario: Conversion completes
- **WHEN** a conversion finishes
- **THEN** the output appears in the Library with source "Local file"
