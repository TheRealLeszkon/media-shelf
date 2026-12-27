import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CONTENT_SECURITY_POLICY, resolveAssetPath, SECURITY_HEADERS, startStaticServer, type StaticServer } from './static-server'

let base: string
let root: string
const servers: Array<{ close(): Promise<void> } | Server> = []

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'ms-static-'))
  root = join(base, 'renderer')
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><div id="root"></div>')
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)')
  writeFileSync(join(root, '.env'), 'SECRET=1')
  writeFileSync(join(base, 'secret.txt'), 'outside')
  symlinkSync(join(base, 'secret.txt'), join(root, 'assets', 'link.txt'))
})
afterAll(async () => {
  for (const s of servers) await (s instanceof Object && 'origin' in s ? (s as StaticServer).close() : new Promise<void>((r) => (s as Server).close(() => r())))
  rmSync(base, { recursive: true, force: true })
})

/** Raw HTTP request so traversal sequences reach the server unnormalized. */
function raw(port: number, path: string, host = `127.0.0.1:${port}`, method = 'GET'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host } }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

function occupy(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve(s))
  })
}

describe('loopback static server', () => {
  it('serves index and assets on 127.0.0.1 with Referrer-Policy', async () => {
    const s = await startStaticServer(root, [0])
    servers.push(s)
    expect(s.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    const index = await raw(s.port, '/')
    expect(index.status).toBe(200)
    expect(index.body).toContain('id="root"')
    expect(index.headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(index.headers['content-type']).toContain('text/html')
    const js = await raw(s.port, '/assets/app.js')
    expect(js.status).toBe(200)
    expect(js.headers['content-type']).toContain('javascript')
  })

  it('rejects path traversal, hidden files, symlink escapes and directory listing', async () => {
    const s = await startStaticServer(root, [0])
    servers.push(s)
    for (const p of ['/../secret.txt', '/assets/../../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e%2f%2e%2e%2fsecret.txt', '/..%5csecret.txt', '/.env', '/assets/link.txt', '/assets', '/assets/', '/%00index.html']) {
      const r = await raw(s.port, p)
      expect(r.status, p).toBe(404)
      expect(r.body).not.toContain('outside')
    }
  })

  it('rejects foreign Host headers and non-GET methods', async () => {
    const s = await startStaticServer(root, [0])
    servers.push(s)
    expect((await raw(s.port, '/', 'evil.example:80')).status).toBe(403)
    expect((await raw(s.port, '/', undefined, 'POST')).status).toBe(405)
  })

  it('falls back through the fixed port list', async () => {
    const blocker = await occupy(0)
    servers.push(blocker)
    const taken = (blocker.address() as { port: number }).port
    const free = await occupy(0)
    const freePort = (free.address() as { port: number }).port
    await new Promise<void>((r) => free.close(() => r()))
    const s = await startStaticServer(root, [taken, freePort])
    servers.push(s)
    expect(s.port).toBe(freePort)
  })

  it('uses an ephemeral port when every fixed port is taken', async () => {
    const blocker = await occupy(0)
    servers.push(blocker)
    const taken = (blocker.address() as { port: number }).port
    const s = await startStaticServer(root, [taken])
    servers.push(s)
    expect(s.port).not.toBe(taken)
  })
})

describe('resolveAssetPath', () => {
  it('maps paths inside the root only', () => {
    expect(resolveAssetPath('/r', '/')).toBe(join('/r', 'index.html'))
    expect(resolveAssetPath('/r', '/assets/a.js?v=1')).toBe(join('/r', 'assets', 'a.js'))
    // URL normalization clamps leading ".." at the root, so this stays inside it.
    expect(resolveAssetPath('/r', '/../etc/passwd')).toBe(join('/r', 'etc', 'passwd'))
    expect(resolveAssetPath('/r', '/a/%2e%2e%2f%2e%2e%2fetc')).toBeNull()
    expect(resolveAssetPath('/r', '/.git/config')).toBeNull()
    expect(resolveAssetPath('/r', '/%E0%A4%A')).toBeNull()
  })
})

describe('Content-Security-Policy header', () => {
  it('is identical to the meta CSP in src/renderer/index.html', () => {
    const html = readFileSync(join(import.meta.dirname, '../../renderer/index.html'), 'utf8')
    const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1]
    expect(meta).toBeTruthy()
    expect(CONTENT_SECURITY_POLICY).toBe(meta)
    expect(SECURITY_HEADERS['Content-Security-Policy']).toBe(meta)
  })

  it('is sent with every response from the static server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ms-csp-'))
    writeFileSync(join(root, 'index.html'), '<!doctype html>')
    const srv = await startStaticServer(root, [0])
    try {
      const res = await fetch(`${srv.origin}/`)
      expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY)
      const missing = await fetch(`${srv.origin}/nope.js`)
      expect(missing.status).toBe(404)
      expect(missing.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY)
    } finally {
      await srv.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
