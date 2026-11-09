#!/usr/bin/env node
import { createServer } from 'node:http'
import { createReadStream, existsSync, mkdirSync, appendFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(here, 'fixtures')
const UNMATCHED_LOG = process.env.VITO_STUB_LOG ?? join(here, 'unmatched.log')
const PORT = Number(process.env.VITO_API_PORT ?? 4399)
const HOST = process.env.VITO_STUB_HOST ?? '127.0.0.1'
const STATIC_ROOT = process.env.VITO_STUB_STATIC ? resolve(process.env.VITO_STUB_STATIC) : null
const API_PREFIX = '/api/v1'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
}

function logUnmatched(entry) {
  try {
    mkdirSync(dirname(UNMATCHED_LOG), { recursive: true })
    appendFileSync(UNMATCHED_LOG, `${new Date().toISOString()} ${entry}\n`)
  } catch {}
}

function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(text)
}

let index = { fixtures: [] }
const byKey = new Map()
const getByPath = new Map()

async function loadIndex() {
  const raw = JSON.parse(await readFile(join(FIXTURES, 'index.json'), 'utf8'))
  index = raw
  byKey.clear()
  getByPath.clear()
  for (const entry of raw.fixtures) {
    const key = `${entry.method} ${entry.path}`
    if (!byKey.has(key)) byKey.set(key, entry)
    if (entry.method === 'GET' && !getByPath.has(entry.path)) getByPath.set(entry.path, entry)
  }
}

async function serveFixture(res, entry) {
  const full = normalize(join(FIXTURES, entry.file))
  if (!full.startsWith(FIXTURES) || !existsSync(full)) {
    json(res, 404, { error: `stub: index names ${entry.file} but it is missing` })
    return
  }
  const body = JSON.parse(await readFile(full, 'utf8'))
  json(res, entry.status ?? 200, body)
}

const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const IMAGE_PATTERN = /^\/api\/v1\/(?:p\/[^/]+\/)?runs\/[^/]+\/images\/[^/]+$/

const SSE_PATTERN = /^\/api\/v1\/(?:p\/[^/]+\/)?(?:workspace\/)?(events|webhooks\/events)$/

const SPECIAL = [
  {
    method: 'GET',
    pattern: /^\/api\/v1\/star-count$/,
    handler: (res) => json(res, 200, { available: false, url: 'https://github.com/MigukNamja/run-pi-in-colima' }),
  },
  {
    method: 'GET',
    pattern: IMAGE_PATTERN,
    handler: (res) => {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
      res.end(PLACEHOLDER_PNG)
    },
  },
  {
    method: 'GET',
    pattern: SSE_PATTERN,
    handler: (res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      res.write(': stub event stream — no events are produced\n\n')
      const keepAlive = setInterval(() => {
        try {
          res.write(': keep-alive\n\n')
        } catch {}
      }, 25_000)
      res.on('close', () => clearInterval(keepAlive))
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/telemetry\/(page|event|error)$/,
    handler: (res) => {
      res.writeHead(204)
      res.end()
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/health$/,
    handler: async (res) => {
      const hit = byKey.get('GET /health')
      if (!hit) return json(res, 500, { error: 'stub: fixtures/index.json has no GET /health' })
      await serveFixture(res, hit)
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/projects$/,
    handler: async (res) => {
      const hit = byKey.get('GET /projects')
      if (!hit) return json(res, 500, { error: 'stub: fixtures/index.json has no GET /projects' })
      await serveFixture(res, hit)
    },
  },
]

function headStatus(res, pathname) {
  res.writeHead(byKey.has(`GET ${unscoped(pathname)}`) ? 200 : 404).end()
}

function specialRouteFor(req, pathname) {
  return SPECIAL.find((rule) => rule.method === req.method && rule.pattern.test(pathname))
}

function mutationFallbackFor(req, path) {
  if (req.method === 'GET') return null
  return getByPath.get(path) ?? null
}

function unmatched(req, res, pathname) {
  logUnmatched(`${req.method} ${pathname}`)
  json(res, 404, { error: `stub: no fixture for ${req.method} ${pathname}` })
}

async function respondFixture(req, res, pathname) {
  const special = specialRouteFor(req, pathname)
  if (special) return special.handler(res)
  const path = unscoped(pathname)
  const exact = byKey.get(`${req.method} ${path}`)
  if (exact) return serveFixture(res, exact)
  const mirror = mutationFallbackFor(req, path)
  if (!mirror) return unmatched(req, res, pathname)
  logUnmatched(`${req.method} ${pathname} -> served GET representation (stub mutation fallback)`)
  return serveFixture(res, mirror)
}

async function handleApi(req, res, pathname) {
  if (req.method === 'HEAD') return headStatus(res, pathname)
  return respondFixture(req, res, pathname)
}

function staticTargetFor(req, pathname) {
  if (!STATIC_ROOT) return null
  const rel = pathname === '/' ? '/index.html' : pathname
  const full = normalize(join(STATIC_ROOT, rel))
  if (!full.startsWith(STATIC_ROOT)) return null
  if (existsSync(full)) return full
  const accept = String(req.headers.accept ?? '')
  if (!accept.includes('text/html')) return null
  return htmlFallbackTarget()
}

function htmlFallbackTarget() {
  const fallback = join(STATIC_ROOT, 'index.html')
  return existsSync(fallback) ? fallback : null
}

async function serveStatic(req, res, pathname) {
  const target = staticTargetFor(req, pathname)
  if (!target) return false
  const info = await stat(target)
  if (!info.isFile()) return false
  res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream', 'content-length': info.size })
  createReadStream(target).pipe(res)
  return true
}

function unscoped(pathname) {
  if (!pathname.startsWith(API_PREFIX)) return pathname
  const rest = pathname.slice(API_PREFIX.length)
  const scoped = /^\/p\/[^/]+(\/.*)$/.exec(rest)
  return scoped ? scoped[1] : rest
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://stub.local')
  if (pathname.startsWith('/api/')) return handleApi(req, res, pathname)
  if (await serveStatic(req, res, pathname)) return
  return unmatched(req, res, pathname)
})

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url ?? '/', 'http://stub.local')
  if (url.pathname !== `${API_PREFIX}/ws`) {
    socket.destroy()
    return
  }
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.destroy()
    return
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      '\r\n',
  )
  const ping = setInterval(() => {
    try {
      socket.write(Buffer.from([0x89, 0x00]))
    } catch {}
  }, 30_000)
  socket.on('close', () => clearInterval(ping))
  socket.on('error', () => clearInterval(ping))
})

await loadIndex()
server.listen(PORT, HOST, () => {
  process.stdout.write(
    `vito stub: ${index.fixtures.length} fixtures, upstream ${index.provenance?.upstream ?? 'unknown'}\nvito stub: listening on http://${HOST}:${PORT}\n`,
  )
})
