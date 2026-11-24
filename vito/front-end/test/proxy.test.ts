import { afterAll, beforeAll, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const REPO = resolve(ROOT, '..', '..')
const STEWARD = join(REPO, 'vito', 'back-end', 'src', 'server.mjs')
const VITE_BIN = join(
  dirname(createRequire(join(ROOT, 'package.json')).resolve('vite/package.json')),
  'bin',
  'vite.js',
)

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

let steward: ChildProcess
let vite: ChildProcess
let viteBase: string
let logDir: string
let hostTokenFile: string

async function waitUntilUp(base: string, what: string, child?: ChildProcess, headers: Record<string, string> = {}): Promise<void> {
  let refused = false
  for (let i = 0; i < 200; i++) {
    if (child && child.exitCode !== null) throw new Error(`${what} exited (code ${child.exitCode})`)
    try {
      const res = await fetch(`${base}/api/v1/health`, { headers })
      if (res.ok) return
      if (res.status === 401) refused = true
    } catch {}
    if (refused) throw new Error(`${what} refused the host token`)
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`${what} never came up`)
}

async function waitForTokenFile(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (existsSync(hostTokenFile)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('the steward never wrote its host token')
}

beforeAll(async () => {
  logDir = mkdtempSync(join(tmpdir(), 'vito-proxy-'))
  hostTokenFile = join(logDir, 'host-token')
  const stewardPort = await freePort()
  steward = spawn(process.execPath, [STEWARD], {
    cwd: REPO,
    env: { ...process.env, VITO_STEWARD_PORT: String(stewardPort), VITO_STEWARD_HOST_TOKEN_FILE: hostTokenFile, VITO_STEWARD_UNMATCHED_LOG: join(logDir, 'cockpit-unmatched.log') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await waitForTokenFile()
  await waitUntilUp(`http://127.0.0.1:${stewardPort}`, 'the steward', steward, { 'x-vito-host-token': readFileSync(hostTokenFile, 'utf8').trim() })
  const vitePort = await freePort()
  viteBase = `http://127.0.0.1:${vitePort}`
  vite = spawn(process.execPath, [VITE_BIN, '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, VITO_STEWARD_PORT: String(stewardPort), VITO_STEWARD_HOST_TOKEN_FILE: hostTokenFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await waitUntilUp(viteBase, 'the vite proxy', vite)
}, 30_000)

afterAll(() => {
  vite?.kill()
  steward?.kill()
  if (logDir) rmSync(logDir, { recursive: true, force: true })
})

it('#516 a POST through the real vite proxy reaches the steward guards as a loopback mutation (400 refusal, not 403)', async () => {
  const { token } = (await (await fetch(`${viteBase}/api/vito/token`)).json()) as { token: string }
  const res = await fetch(`${viteBase}/api/v1/p/workspace/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: viteBase, 'x-vito-token': token },
    body: JSON.stringify({ task: 'prove the proxy', runner: 'codex' }),
  })
  expect(res.status).toBe(400)
  const body = (await res.json()) as { error: string }
  expect(body.error).toMatch(/runner 'codex' is not wired in the Vito steward/)
})

it('#967 a loopback POST without the token is refused 403 through the proxy', async () => {
  const res = await fetch(`${viteBase}/api/v1/p/workspace/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: viteBase },
    body: '{}',
  })
  expect(res.status).toBe(403)
  const body = (await res.json()) as { error: string }
  expect(body.error).toMatch(/x-vito-token/)
})

it('#516 the proxy still forwards a foreign origin so the steward can 403 it', async () => {
  const res = await fetch(`${viteBase}/api/v1/p/workspace/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
    body: '{}',
  })
  expect(res.status).toBe(403)
  const body = (await res.json()) as { error: string }
  expect(body.error).toMatch(/origin 'http:\/\/evil\.example' is not allowed/)
})

it('#516 a live read proxied by vite answers the steward, not a fixture', async () => {
  const res = await fetch(`${viteBase}/api/v1/health`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { repoRoot: string; defaultRunner: string }
  expect(body.repoRoot).toBe(REPO)
  expect(body.defaultRunner).toBe('pi')
})

it('#516 an allowlisted fixture read proxied by vite is byte-identical', async () => {
  const expected = readFileSync(join(ROOT, 'server', 'fixtures', 'api', 'GET_v1_projects.json'))
  const res = await fetch(`${viteBase}/api/v1/projects`)
  expect(res.status).toBe(200)
  const raw = Buffer.from(await res.arrayBuffer())
  expect(raw.equals(expected)).toBe(true)
})

it('#522 the vite proxy upgrades /api/v1/ws to the steward and a subscribe answers with a steward frame', async () => {
  const ws = new WebSocket(`${viteBase.replace(/^http/, 'ws')}/api/v1/ws`)
  const messages: unknown[] = []
  const opened = new Promise<void>((done, fail) => {
    ws.onopen = () => done()
    ws.onerror = () => fail(new Error('the upgrade through the proxy failed'))
    setTimeout(() => fail(new Error('the upgrade never completed')), 10_000)
  })
  const nextMessage = new Promise<unknown>((done, fail) => {
    ws.onmessage = (event) => {
      messages.push(JSON.parse(String(event.data)) as unknown)
      done(messages[messages.length - 1])
    }
    setTimeout(() => fail(new Error(`no frame arrived; got ${JSON.stringify(messages)}`)), 10_000)
  })
  await opened
  ws.send(JSON.stringify({ type: 'subscribe', topic: 'run:20990101-000000-wstest' }))
  const frame = (await nextMessage) as { type: string; topic?: string; error?: string }
  expect(frame.type).toBe('error')
  expect(frame.topic).toBe('run:20990101-000000-wstest')
  expect(frame.error).toMatch(/unknown run '20990101-000000-wstest'/)
  ws.close()
}, 20_000)
