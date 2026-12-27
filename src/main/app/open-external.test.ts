import { describe, expect, it } from 'vitest'
import { isAllowedExternalUrl } from './open-external'

describe('isAllowedExternalUrl', () => {
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/',
    'https://m.youtube.com/watch?v=x',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://archive.org/details/x',
    'http://www.archive.org/details/x',
    'https://WWW.YOUTUBE.COM./watch'
  ])('allows %s', (u) => expect(isAllowedExternalUrl(u)).toBe(true))

  it.each([
    'https://evil.com/?youtube.com',
    'https://youtube.com.evil.com/',
    'https://notyoutube.com/',
    'https://evilarchive.org/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'mailto:a@youtube.com',
    'https://user:pass@youtube.com/',
    'not a url',
    42,
    null,
    `https://youtube.com/${'a'.repeat(3000)}`
  ])('refuses %s', (u) => expect(isAllowedExternalUrl(u)).toBe(false))
})
