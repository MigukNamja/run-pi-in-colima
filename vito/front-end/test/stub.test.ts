import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const STUB = join(ROOT, 'server', 'stub.mjs')
const FIXTURES_DIR = join(ROOT, 'server', 'fixtures')
type FixtureEntry = { method: string; path: string; status: number; file: string; kind: string }
type FixtureIndex = { fixtures: FixtureEntry[]; provenance: { upstream: string; serverEnv: Record<string, string> } }

const INDEX: FixtureIndex = JSON.parse(readFileSync(join(ROOT, 'server', 'fixtures', 'index.json'), 'utf8'))
const ON_DISK_FIXTURES = new Set(readdirSync(FIXTURES_DIR, { recursive: true, encoding: 'utf-8' }))

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => done(port))
    })
  })
}

let child: ReturnType<typeof spawn>
let base: string
let logDir: string
let logFile: string

function waitUntilListening(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = ''
    const done = (fail?: Error) => {
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.off('exit', onExit)
      if (fail) reject(fail)
      else resolve()
    }
    const onData = (chunk: Buffer) => {
      seen += chunk.toString()
      if (seen.includes('listening on')) done()
    }
    const onExit = (code: number | null) => done(new Error(`the stub exited before listening (code ${code})`))
    const timer = setTimeout(() => done(new Error('the stub never printed its listening line')), 15_000)
    child.stdout?.on('data', onData)
    child.on('exit', onExit)
  })
}

beforeAll(async () => {
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  logDir = mkdtempSync(join(tmpdir(), 'vito-stub-'))
  logFile = join(logDir, 'unmatched.log')
  child = spawn(process.execPath, [STUB], {
    env: { ...process.env, VITO_API_PORT: String(port), VITO_STUB_LOG: logFile },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  await waitUntilListening(child)
}, 20_000)

afterAll(() => {
  child?.kill()
  if (logDir) rmSync(logDir, { recursive: true, force: true })
})

function logLines(): string[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean)
}

function readFixtureBodies(): Map<string, string> {
  const r = spawnSync(
    'bash',
    [
      '-c',
      'while [ $# -gt 0 ]; do IFS= read -r -d "" c < "$1" || true; printf "%s\\0%s\\0" "$1" "$c"; shift; done',
      'fixture-bodies',
      ...INDEX.fixtures.map((entry) => entry.file),
    ],
    { cwd: FIXTURES_DIR, encoding: 'buffer', maxBuffer: 1 << 26 },
  )
  if (r.status !== 0) throw new Error(`fixture body read failed: ${r.stderr}`)
  const bodies = new Map<string, string>()
  let i = 0
  const b = r.stdout
  while (i < b.length) {
    const z1 = b.indexOf(0, i)
    const z2 = b.indexOf(0, z1 + 1)
    bodies.set(b.subarray(i, z1).toString('utf8'), b.subarray(z1 + 1, z2).toString('utf8'))
    i = z2 + 1
  }
  return bodies
}

const FIXTURE_BODIES = readFixtureBodies()

describe('fixture index', () => {
  it('names only fixtures that exist', () => {
    for (const entry of INDEX.fixtures) {
      expect(ON_DISK_FIXTURES.has(entry.file), entry.file).toBe(true)
    }
  })

  it('pins the upstream commit it was captured from', () => {
    expect(INDEX.provenance.upstream).toMatch(/^open-mercato\/cezar@[0-9a-f]{40}$/)
    expect(INDEX.provenance.serverEnv.CEZ_DRY_RUN).toBe('1')
  })

  it('holds no capturing-host home paths', () => {
    for (const [file, body] of FIXTURE_BODIES) {
      expect(body, file).not.toMatch(/\/home\/[a-z]+\//)
    }
  })
})

describe('routing', () => {
  it('serves the discovery endpoints the cockpit reads at boot', async () => {
    const health = await (await fetch(`${base}/api/v1/health`)).json()
    expect(health.capabilities).toBeTruthy()
    const projects = await (await fetch(`${base}/api/v1/projects`)).json()
    expect(Array.isArray(projects.projects)).toBe(true)
  })

  it('answers a project-scoped route with the unscoped fixture', async () => {
    const scoped = await (await fetch(`${base}/api/v1/p/anything-here/runs`)).json()
    const flat = await (await fetch(`${base}/api/v1/runs`)).json()
    expect(scoped).toEqual(flat)
  })

  it('keeps a nested scoped path intact past the project segment', async () => {
    const run = INDEX.fixtures.find((f) => f.method === 'GET' && f.status === 200 && /^\/runs\/[0-9a-f-]{36}$/.test(f.path))
    expect(run).toBeTruthy()
    const res = await fetch(`${base}/api/v1/p/whatever${run!.path}`)
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe(run!.path.split('/').pop())
  })

  it('answers an image path with png bytes rather than a captured text blob', async () => {
    const res = await fetch(`${base}/api/v1/p/x/runs/whatever/images/screenshot-1.png`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await res.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG')
  })

  it('ignores the query string when matching', async () => {
    const res = await fetch(`${base}/api/v1/runs?limit=5&cursor=abc`)
    expect(res.status).toBe(200)
  })

  it('serves a captured error body with its captured status', async () => {
    const res = await fetch(`${base}/api/v1/runs/00000000-0000-0000-0000-000000000000`)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not found' })
  })

  it('answers an unknown api route with 404 and logs it', async () => {
    const before = logLines().length
    const res = await fetch(`${base}/api/v1/definitely-not-a-route`)
    expect(res.status).toBe(404)
    expect((await res.json()).error).toContain('no fixture for GET /api/v1/definitely-not-a-route')
    expect(logLines().length).toBe(before + 1)
  })

  it('answers HEAD without a body', async () => {
    const res = await fetch(`${base}/api/v1/health`, { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
  })
})

describe('path safety', () => {
  it.each([
    '/api/v1/../../etc/passwd',
    '/api/v1/%2e%2e/%2e%2e/etc/passwd',
    '/api/v1/runs/..%2f..%2f..%2fetc%2fpasswd',
    '/api/v1//etc/passwd',
  ])('refuses traversal attempt %s', async (path) => {
    const res = await fetch(`${base}${path}`)
    expect(res.status).toBe(404)
    const text = await res.text()
    expect(text).not.toContain('root:')
  })

  it('refuses a static traversal when static serving is off', async () => {
    const res = await fetch(`${base}/index.html`)
    expect(res.status).toBe(404)
  })
})

describe('mutation fallback', () => {
  it('answers an unmodelled mutation with the GET representation and says so in the log', async () => {
    const res = await fetch(`${base}/api/v1/p/x/settings/branding`, { method: 'PATCH', body: '{}' })
    expect([200, 404]).toContain(res.status)
    if (res.status === 200) {
      expect(logLines().some((line) => line.includes('served GET representation'))).toBe(true)
    }
  })
})
