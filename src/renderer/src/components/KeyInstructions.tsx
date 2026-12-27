/** Short instructions for getting a YouTube Data API key (shown in Search and Settings). */
export function KeyInstructions() {
  return (
    <ol className="key-steps" aria-label="How to get a YouTube API key">
      <li>
        Open the Google Cloud Console at <code>console.cloud.google.com</code> and create a project.
      </li>
      <li>
        Under <em>APIs &amp; Services → Library</em>, enable <strong>YouTube Data API v3</strong>.
      </li>
      <li>
        Under <em>Credentials</em>, choose <strong>Create credentials → API key</strong> and copy it.
      </li>
      <li>Paste the key in Settings and save. It stays on this computer.</li>
    </ol>
  )
}
