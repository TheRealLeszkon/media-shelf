# Spec Delta

## Purpose

Provides the desktop window, navigation, theming and keyboard shortcuts that every other feature lives in, and holds the app's startup and responsiveness targets.

## ADDED Requirements

### Requirement: Supported platforms and installer
The app SHALL be delivered as a single installer per platform for macOS on Apple Silicon and for Windows x64. Installing SHALL NOT require the user to install any other tool, including ffmpeg, yt-dlp or a JavaScript runtime.

#### Scenario: Fresh install on macOS
- **WHEN** the user installs the app on an Apple Silicon Mac that has no ffmpeg, yt-dlp or Deno installed
- **THEN** search, playback, downloads and conversion all work without further setup

#### Scenario: Fresh install on Windows
- **WHEN** the user runs the Windows installer on a machine with no media tools installed
- **THEN** the app installs and every v1 feature works without further setup

### Requirement: Sidebar navigation
The app SHALL show a persistent sidebar with the sections Search, Paste, Convert, Activity, Library, History and Settings, and SHALL highlight the current section.

#### Scenario: Switching sections
- **WHEN** the user clicks Library in the sidebar
- **THEN** the Library section is shown and Library is highlighted in the sidebar

### Requirement: Default starting section
The app SHALL open on Search with the search box focused when online, and SHALL open on Library when no internet connection is available at startup.

#### Scenario: Online startup
- **WHEN** the app starts with a working internet connection
- **THEN** the Search section is shown and typing goes straight into the search box

#### Scenario: Offline startup
- **WHEN** the app starts with no internet connection
- **THEN** the Library section is shown

### Requirement: System theme
The app SHALL follow the operating system's light or dark appearance, using a dark-first design with a single accent color, and SHALL switch live when the system appearance changes.

#### Scenario: System switches to light mode
- **WHEN** the operating system changes from dark to light appearance while the app is open
- **THEN** the app switches to its light theme without a restart

### Requirement: Native window controls
The app SHALL use the platform's native window controls: inset traffic-light buttons on macOS and the standard minimize, maximize and close controls on Windows.

#### Scenario: Window controls on macOS
- **WHEN** the app window is shown on macOS
- **THEN** the close, minimize and zoom buttons appear inset in the top-left of the window and behave like native buttons

### Requirement: In-app keyboard shortcuts
The app SHALL support Cmd+K on macOS or Ctrl+K on Windows to focus search, Space to play or pause the active player when no text field is focused, and paste on the Paste tab to add the clipboard's links.

#### Scenario: Jump to search
- **WHEN** the user presses Cmd+K or Ctrl+K from any section
- **THEN** the Search section is shown with the search box focused

#### Scenario: Space in a text field
- **WHEN** the search box is focused and the user presses Space
- **THEN** a space is typed and playback is not toggled

### Requirement: Startup time targets
On the reference hardware (an M1-class Mac and a mid-range Windows laptop with an SSD), the app window SHALL become visible within 0.5 s of launch, and the app SHALL be usable within 1.5 s on macOS and 2.5 s on Windows from a cold start and within 1.0 s from a warm start.

#### Scenario: Cold start on macOS
- **WHEN** the app is launched on the reference Mac after a reboot
- **THEN** the window is visible within 0.5 s and the starting section accepts input within 1.5 s

#### Scenario: Warm start
- **WHEN** the app is relaunched shortly after being quit
- **THEN** the starting section accepts input within 1.0 s

### Requirement: Startup timing is recorded
The app SHALL record the time from launch to window visible and from launch to usable for each start, and SHALL make the most recent values viewable by the user.

#### Scenario: Checking startup timing
- **WHEN** the user opens the startup timing view after launching the app
- **THEN** the launch-to-visible and launch-to-usable times for the latest start are shown in milliseconds

### Requirement: Responsiveness targets
The UI SHALL show visible feedback to a click or keypress within 100 ms at the 95th percentile, SHALL NOT block for longer than 50 ms while downloads or conversions run, and SHALL scroll lists of 10,000 items at 60 frames per second.

#### Scenario: Interaction during conversion
- **WHEN** a video conversion and a download are running and the user switches sections and types in search
- **THEN** each interaction shows feedback within 100 ms and no single UI block exceeds 50 ms

#### Scenario: Scrolling a large history
- **WHEN** History contains 10,000 entries and the user scrolls quickly through it
- **THEN** scrolling stays at 60 frames per second

### Requirement: Resource limits
The app SHALL use no more than 300 MB of memory in total when idle, and each platform's installer SHALL be no larger than 200 MB.

#### Scenario: Idle memory
- **WHEN** the app has been open and idle on Library for one minute with no jobs running
- **THEN** total memory across all app processes is 300 MB or less
