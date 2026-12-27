import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

// Production loopback origin (task 2.2, design D2). Serving the renderer over http://127.0.0.1 gives the
// YouTube embed a proper Referer, avoiding player error 153. Only built renderer assets are served.

export const FIXED_PORTS = [47831, 47832, 47833] as const

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8'
}

/**
 * Must stay identical to the meta CSP in src/renderer/index.html (a test checks this). Sending it as a header too
 * means it applies from the first byte and to every asset, not only once the HTML parser reaches the meta tag.
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' media: https://i.ytimg.com data:; media-src 'self' media:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'self'"

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin'
}

/**
 * Resolves a request path inside `root`, or null when it escapes the root, is malformed or hidden.
 * `/` maps to index.html. Directory requests are never listed.
 */
export function resolveAssetPath(root: string, rawUrl: string): string | null {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname)
  } catch {
    return null
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null
  if (pathname === '/' || pathname === '') pathname = '/index.html'
  const segments = pathname.split('/').filter(Boolean)
  if (segments.some((s) => s === '..' || s.startsWith('.'))) return null
  const full = resolve(root, ...segments)
  const rel = relative(root, full)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return full
}

export interface StaticServer {
  server: Server
  port: number
  origin: string
  close(): Promise<void>
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolvePort((server.address() as AddressInfo).port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen({ port, host: '127.0.0.1', exclusive: true })
  })
}

/** Starts the server on the first free port of `ports`; falls back to an ephemeral port only if all are taken. */
export async function startStaticServer(rootDir: string, ports: readonly number[] = FIXED_PORTS): Promise<StaticServer> {
  const root = await realpath(rootDir)
  const server = createServer((req, res) => {
    void (async () => {
      const headers = { ...SECURITY_HEADERS }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end()
        return
      }
      // Reject requests for another Host (DNS rebinding): only our loopback origin may load assets.
      const host = req.headers.host ?? ''
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
        res.writeHead(403, headers).end()
        return
      }
      const path = resolveAssetPath(root, req.url ?? '/')
      if (!path) {
        res.writeHead(404, headers).end('Not found')
        return
      }
      try {
        const real = await realpath(path)
        if (real !== root && !real.startsWith(root + sep)) throw new Error('outside root')
        const s = await stat(real)
        if (!s.isFile()) throw new Error('not a file')
        const type = TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream'
        res.writeHead(200, {
          ...headers,
          'Content-Type': type,
          'Content-Length': s.size,
          'Cache-Control': real.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable'
        })
        if (req.method === 'HEAD') res.end()
        else createReadStream(real).pipe(res)
      } catch {
        res.writeHead(404, headers).end('Not found')
      }
    })()
  })

  let port: number | null = null
  for (const candidate of ports) {
    try {
      port = await listen(server, candidate)
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' && (err as NodeJS.ErrnoException).code !== 'EACCES') throw err
    }
  }
  port ??= await listen(server, 0)
  return {
    server,
    port,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(() => r()))
  }
}

export function rendererRoot(mainDir: string): string {
  return join(mainDir, '..', 'renderer')
}
