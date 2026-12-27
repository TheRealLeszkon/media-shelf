import { _electron as electron, expect, test } from '@playwright/test'
import { removeDir, tempDir } from './helpers'

test('app launches and exposes a locked-down renderer', async () => {
  // Own userData (like every other spec), so the single-instance lock can't collide with an instance from a
  // previous test that is still shutting down, and the real profile is never touched.
  const userData = tempDir('launch')
  const app = await electron.launch({ args: ['.'], env: { ...(process.env as Record<string, string>), MEDIA_SHELF_TEST_USER_DATA: userData } })
  try {
    const win = await app.firstWindow()
    await expect(win.locator('#root')).not.toBeEmpty()
    expect(await win.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined')
    expect(await win.evaluate(() => typeof (globalThis as unknown as { mediaShelf: { invoke: unknown } }).mediaShelf.invoke)).toBe('function')
  } finally {
    await app.close()
    removeDir(userData)
  }
})
