# Spec Delta

## Purpose

Runs downloads and conversions through one shared queue shown in the Activity section, with progress, control over each job, and automatic recovery around connectivity loss and restarts.

## ADDED Requirements

### Requirement: Shared queue in Activity
Downloads and conversions SHALL be listed together in the Activity section in the order they were added, each showing its title, kind (download or conversion), output format and state: waiting, waiting for connection, running, paused, completed, failed or cancelled.

#### Scenario: Mixed jobs
- **WHEN** the user queues two downloads and one conversion
- **THEN** Activity lists all three in the order they were added, with their kind and state

### Requirement: Concurrency limit
The queue SHALL run at most 2 jobs at a time and SHALL start the next waiting job as soon as a running job ends.

#### Scenario: Five jobs queued
- **WHEN** the user queues five jobs at once
- **THEN** two run and three wait, and a waiting job starts as soon as one of the running jobs finishes

### Requirement: Progress reporting
Running jobs SHALL show percentage progress, and running downloads SHALL also show speed and estimated time remaining.

#### Scenario: Download in progress
- **WHEN** a download is running
- **THEN** its row shows percent complete, current speed and time remaining, updated at least once per second

### Requirement: Cancel a job
The user SHALL be able to cancel any waiting or running job. Cancelling SHALL stop the work and remove any partial output files.

#### Scenario: Cancel a running download
- **WHEN** the user cancels a download that is 40% complete
- **THEN** the job shows as cancelled and no partial file remains in the download folder

### Requirement: Retry a job
The user SHALL be able to retry any failed or cancelled job, which puts it back in the queue with the same settings.

#### Scenario: Retry after failure
- **WHEN** the user clicks Retry on a failed download
- **THEN** the job returns to the queue as waiting with the same link and format

### Requirement: Pause and resume on connectivity loss
When the internet connection is lost, running download jobs SHALL pause and new download jobs SHALL wait as "waiting for connection". When the connection returns, they SHALL resume automatically. Conversion jobs SHALL continue offline.

#### Scenario: Connection drops during a download
- **WHEN** the connection is lost while a download is 60% complete
- **THEN** the job shows as paused, and when the connection returns it resumes without the user doing anything

#### Scenario: Adding links while offline
- **WHEN** the user adds links on the Paste tab with no internet connection
- **THEN** the jobs are queued as "waiting for connection" and start automatically once online

#### Scenario: Conversion while offline
- **WHEN** a conversion is queued with no internet connection
- **THEN** it runs normally

### Requirement: Queue survives restarts
Waiting, paused and interrupted jobs SHALL still be in the queue after the app is quit and reopened, and SHALL continue automatically. Interrupted running jobs SHALL restart.

#### Scenario: Quit with jobs waiting
- **WHEN** the user quits the app with one running and two waiting downloads and reopens it
- **THEN** all three are in the queue and resume, with the interrupted one restarting

### Requirement: Quit confirmation with active jobs
When the user quits while jobs are running, the app SHALL ask for confirmation and say that the jobs will continue next time the app opens.

#### Scenario: Quit during a download
- **WHEN** the user quits the app while a download is running
- **THEN** a confirmation explains the download will resume next time, and the app quits only if the user confirms

### Requirement: Clear finished jobs
The user SHALL be able to clear completed, failed and cancelled jobs from Activity without affecting History or Library.

#### Scenario: Clearing finished jobs
- **WHEN** the user clicks "Clear finished"
- **THEN** completed, failed and cancelled jobs disappear from Activity, and their History entries and Library files remain
