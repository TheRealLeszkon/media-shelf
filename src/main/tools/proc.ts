import { execFile, spawn, type ChildProcess } from 'node:child_process'

// Child-process helpers. Everything is asynchronous: the main process and job runner never block on a tool.

export interface RunOptions {
  signal?: AbortSignal
  onStdoutLine?: (line: string) => void
  onStderrLine?: (line: string) => void
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export interface RunResult {
  code: number | null
  signal: NodeJS.Signals | null
  /** The last ~64 KB of stderr, for error mapping. */
  stderr: string
  aborted: boolean
}

const TAIL = 64 * 1024

/** Kills a process and its children (yt-dlp spawns ffmpeg). */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill())
  } else {
    try {
      // Negative pid: the whole process group (we spawn detached so the child leads its group).
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
}

function lineSplitter(onLine?: (line: string) => void): (chunk: Buffer) => void {
  let buf = ''
  return (chunk) => {
    if (!onLine) return
    buf += chunk.toString('utf8')
    const parts = buf.split(/\r\n|\n|\r/)
    buf = parts.pop() ?? ''
    for (const p of parts) if (p) onLine(p)
  }
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      resolve({ code: null, signal: null, stderr: '', aborted: true })
      return
    }
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stderr = ''
    let aborted = false
    const onAbort = () => {
      aborted = true
      killTree(child)
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    const out = lineSplitter(opts.onStdoutLine)
    const errLines = lineSplitter(opts.onStderrLine)
    child.stdout!.on('data', out)
    child.stderr!.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf8')).slice(-TAIL)
      errLines(c)
    })
    child.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    child.on('close', (code, signal) => {
      opts.signal?.removeEventListener('abort', onAbort)
      out(Buffer.from('\n'))
      errLines(Buffer.from('\n'))
      resolve({ code, signal, stderr, aborted })
    })
  })
}

/** Runs a short command and returns stdout, or null on any failure/timeout. */
export function capture(cmd: string, args: string[], timeoutMs = 15_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : stdout)
    })
  })
}

/** Like capture, but keeps stderr for error mapping. */
export function captureWithError(
  cmd: string,
  args: string[],
  timeoutMs = 60_000
): Promise<{ ok: true; stdout: string } | { ok: false; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, stderr: String(stderr || (err as Error).message) })
      else resolve({ ok: true, stdout })
    })
  })
}
