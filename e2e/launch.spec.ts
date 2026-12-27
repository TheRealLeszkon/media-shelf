import { _electron as electron, expect, test } from '@playwright/test'

test('app launches and exposes a locked-down renderer', async () => {
  const app = await electron.launch({ args: ['.'] })
  const win = await app.firstWindow()
  await expect(win.locator('#root')).not.toBeEmpty()
  expect(await win.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined')
  expect(await win.evaluate(() => typeof (globalThis as unknown as { mediaShelf: { invoke: unknown } }).mediaShelf.invoke)).toBe('function')
  await app.close()
})
