# Spec Delta

## Purpose

Keeps a local timeline of what the user did in the app (searches, plays, downloads, conversions and failures) so they can find and repeat past actions, with full control over what is kept.

## ADDED Requirements

### Requirement: Recorded actions
While history is not paused, the app SHALL record searches, YouTube and local plays, completed downloads, completed conversions, and failed downloads and conversions, each with its time and enough detail to repeat it.

#### Scenario: Download recorded
- **WHEN** a download of "Song A" as MP3 completes
- **THEN** History shows a "downloaded Song A (MP3)" entry with its time

### Requirement: Timeline view
History SHALL show entries newest first, grouped by day (Today, Yesterday, then dates), with a filter by type and text search. Search over 10,000 entries SHALL return results within 50 ms.

#### Scenario: Filtering to failures
- **WHEN** the user selects the Failed filter
- **THEN** only failed download and conversion entries are listed, grouped by day

### Requirement: Repeat from history
Clicking an entry SHALL repeat it: a search entry runs the search again, a play entry plays the item again, and a failed entry offers Retry, which queues the job again with the same settings.

#### Scenario: Re-running a search
- **WHEN** the user clicks a "searched lofi beats" entry
- **THEN** the Search section opens and shows results for "lofi beats"

#### Scenario: Retrying a failure
- **WHEN** the user clicks Retry on a failed download entry
- **THEN** the download is queued again with the same link and format

### Requirement: Delete, clear and pause
The user SHALL be able to delete individual entries, clear all history after confirmation, and pause and resume recording. While paused, History SHALL show that recording is paused.

#### Scenario: Pausing history
- **WHEN** the user pauses history and then searches for something
- **THEN** no entry is recorded for that search and History shows a "History paused" notice

#### Scenario: Clearing all history
- **WHEN** the user chooses Clear all and confirms
- **THEN** History is empty and Library files are untouched

### Requirement: History is stored locally and kept until cleared
History SHALL be stored only on the local machine, SHALL be kept until the user deletes or clears it, and SHALL be fully viewable offline, including thumbnails.

#### Scenario: Offline history
- **WHEN** the user opens History with no internet connection
- **THEN** all entries display with their thumbnails
