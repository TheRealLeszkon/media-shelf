import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { MainToRunner } from '../jobs/protocol'
import { RunnerSupervisor, type ChildLike } from '../jobs/runner-supervisor'
import { QuitGuard, quitPrompt } from './quit-guard'
import { THEME, windowOptions } from './window'

describe('windowOptions (task 2.3)', () => {
  it('uses hiddenInset traffic lights on macOS and a title bar overlay on Windows', () => {
    const mac = windowOptions('darwin', true, '/p.cjs')
    expect(mac.titleBarStyle).toBe('hiddenInset')
    expect(mac.titleBarOverlay).toBeUndefined()
    const win = windowOptions('win32', false, '/p.cjs')
    expect(win.titleBarStyle).toBe('hidden')
    expect(win.titleBarOverlay).toEqual({ color: THEME.light.overlay, symbolColor: THEME.light.symbols, height: 34 })
  })

  it('stays hidden until ready-to-show with a theme-matched background', () => {
    expect(windowOptions('darwin', true, '/p').show).toBe(false)
    expect(windowOptions('darwin', true, '/p').backgroundColor).toBe(THEME.dark.background)
    expect(windowOptions('win32', false, '/p').backgroundColor).toBe(THEME.light.background)
  })

  it('keeps the renderer locked down (task 2.1)', () => {
    expect(windowOptions('win32', true, '/preload/index.cjs').webPreferences).toMatchObject({
      preload: '/preload/index.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true
    })
  })
})

describe('quit confirmation (spec: Quit during a download)', () => {
  it('only asks while jobs are running, and says they will resume', () => {
    expect(quitPrompt([{ state: 'waiting', kind: 'download' }, { state: 'completed', kind: 'download' }])).toBeNull()
    expect(quitPrompt([{ state: 'running', kind: 'download' }])).toEqual({
      message: '1 download is still running. Quit anyway?',
      detail: 'It will resume automatically the next time you open media-shelf.'
    })
    expect(quitPrompt([{ state: 'running', kind: 'download' }, { state: 'running', kind: 'conversion' }])!.message).toBe('1 download and 1 conversion are still running. Quit anyway?')
  })

  it('quits only after the user confirms', async () => {
    let answer = false
    const quit = vi.fn()
    const confirm = vi.fn(async () => answer)
    const guard = new QuitGuard(() => [{ state: 'running', kind: 'download' }], confirm, quit)
    const ev = { preventDefault: vi.fn() }
    expect(guard.intercept(ev)).toBe(false)
    expect(ev.preventDefault).toHaveBeenCalled()
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(quit).not.toHaveBeenCalled()
    answer = true
    expect(guard.intercept(ev)).toBe(false)
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1))
    expect(guard.intercept({ preventDefault: vi.fn() })).toBe(true) // the real quit passes through
  })

  it('lets the app quit straight away when nothing runs', () => {
    const guard = new QuitGuard(() => [], vi.fn(), vi.fn())
    const ev = { preventDefault: vi.fn() }
    expect(guard.intercept(ev)).toBe(true)
    expect(ev.preventDefault).not.toHaveBeenCalled()
  })
})

class FakeChild extends EventEmitter implements ChildLike {
  sent: unknown[] = []
  killed = false
  postMessage(msg: unknown) {
    this.sent.push(msg)
  }
  kill() {
    this.killed = true
    return true
  }
}

describe('RunnerSupervisor (crash restart, design D1)', () => {
  it('initialises each runner and restarts it with backoff after a crash', () => {
    const children: FakeChild[] = []
    const timers: Array<[() => void, number]> = []
    const starts: number[] = []
    const sup = new RunnerSupervisor({
      fork: () => {
        const c = new FakeChild()
        children.push(c)
        return c
      },
      onMessage: vi.fn(),
      onStart: (post) => {
        starts.push(children.length)
        post({ t: 'init' } as MainToRunner)
      },
      setTimer: (fn, ms) => timers.push([fn, ms])
    })
    sup.start()
    children[0]!.emit('spawn')
    expect(children[0]!.sent).toEqual([{ t: 'init' }])
    children[0]!.emit('exit', 1)
    expect(sup.running).toBe(false)
    expect(timers[0]![1]).toBe(500)
    timers[0]![0]()
    children[1]!.emit('spawn')
    expect(children[1]!.sent).toEqual([{ t: 'init' }])
    children[1]!.emit('exit', 1)
    expect(timers[1]![1]).toBe(1000)
    expect(starts).toEqual([1, 2])
  })

  it('forwards messages only from the current child and stops without restarting', () => {
    const onMessage = vi.fn()
    let child!: FakeChild
    const setTimer = vi.fn()
    const sup = new RunnerSupervisor({ fork: () => (child = new FakeChild()), onMessage, onStart: () => undefined, setTimer })
    sup.start()
    child.emit('message', { t: 'ready' })
    expect(onMessage).toHaveBeenCalledWith({ t: 'ready' })
    sup.stop()
    expect(child.sent).toEqual([{ t: 'shutdown' }])
    child.emit('exit', 0)
    expect(setTimer).not.toHaveBeenCalled()
  })
})
