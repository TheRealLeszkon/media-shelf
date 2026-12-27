// app:openExternal allowlist: only youtube.com, youtu.be and archive.org (and their subdomains) over http(s).

const ALLOWED = ['youtube.com', 'youtu.be', 'archive.org']

export function isAllowedExternalUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2048) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  return ALLOWED.some((d) => host === d || host.endsWith(`.${d}`))
}
