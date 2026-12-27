# Spec Delta

## Purpose

Lets the user find YouTube videos from inside the app through the official YouTube Data API, and explains clearly when search cannot run.

## ADDED Requirements

### Requirement: Search YouTube videos
The app SHALL search YouTube for videos matching the user's query through the official YouTube Data API using the user's API key, and SHALL list the results with thumbnail, title, channel name and duration.

#### Scenario: Successful search
- **WHEN** the user types "lofi beats" and presses Enter with a valid key and an internet connection
- **THEN** a list of matching videos is shown, each with thumbnail, title, channel and duration

#### Scenario: No results
- **WHEN** a search returns no videos
- **THEN** the app shows "No results for" followed by the query, instead of an empty list

### Requirement: Results render promptly
The app SHALL display search results within 150 ms of receiving the API response.

#### Scenario: Measuring result rendering
- **WHEN** the API response for a search arrives
- **THEN** the results are visible within 150 ms

### Requirement: Result actions
Each search result SHALL offer Play, which plays it in the app, and Download, which adds it to the download queue in the current default format.

#### Scenario: Downloading from results
- **WHEN** the user clicks Download on a search result
- **THEN** the video is added to the Activity queue in the default format and the button shows it was queued

### Requirement: Recent search caching
The app SHALL reuse results for a query repeated within a cache period instead of calling the API again, to conserve the daily quota.

#### Scenario: Repeated query
- **WHEN** the user searches "lofi beats", searches something else, and then searches "lofi beats" again within the cache period
- **THEN** the second "lofi beats" results appear without a new API call

### Requirement: Quota exhaustion message
When YouTube reports that the daily quota is used up, the app SHALL show that the daily search limit has been reached, that it resets at midnight Pacific time, and that Paste and Library still work.

#### Scenario: Quota exceeded
- **WHEN** a search fails because the API key's daily quota is exhausted
- **THEN** Search shows the daily-limit message instead of results, and the Paste and Library sections remain usable

### Requirement: Invalid or revoked key message
When YouTube rejects the API key during a search, the app SHALL say the key is invalid or no longer allowed and link to Settings.

#### Scenario: Key revoked
- **WHEN** a search fails because YouTube rejects the key
- **THEN** Search shows an invalid-key message with a link to Settings

### Requirement: Search requires internet
When there is no internet connection, Search SHALL show that it needs an internet connection, that Library, History and Convert work offline, and SHALL offer Try again and Open Library actions.

#### Scenario: Searching offline
- **WHEN** the user opens Search with no internet connection
- **THEN** the offline message is shown with Try again and Open Library buttons
