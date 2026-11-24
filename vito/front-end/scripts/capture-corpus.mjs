#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const BASE = process.env.CAPTURE_BASE
const OUT = process.env.CAPTURE_OUT ?? 'server/fixtures/captured'

if (!BASE) {
  console.error('usage: CAPTURE_BASE=http://127.0.0.1:4321 node scripts/capture-corpus.mjs')
  console.error('boots no server: point it at a cezar server running CEZ_DRY_RUN=1 (see NOTICE)')
  process.exit(2)
}

let chromium
try {
  ({ chromium } = await import('playwright'))
} catch {
  console.error('scripts/capture-corpus.mjs needs playwright, which the sandbox image bakes in at /home/agent/node_modules — rebuild the image: bin/afk.sh --rebuild (AFK) or bin/init-repo.sh . (interactive)')
  process.exit(2)
}

mkdirSync(join(OUT, 'api'), { recursive: true })
mkdirSync(join(OUT, 'shots'), { recursive: true })

const seen = new Map()

function slug(method, u) {
  const url = new URL(u)
  let p = decodeURIComponent(url.pathname).replace(/^\/api\//, '').replace(/^\//, '')
  p = p.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 140)
  const q = url.search ? `_${url.search.replace(/[^a-zA-Z0-9]+/g, '_').slice(1, 60)}` : ''
  return `${method}_${p}${q}.json`
}

async function record(response) {
  const u = response.url()
  if (!u.includes('/api/')) return
  const req = response.request()
  const method = req.method()
  const path = new URL(u).pathname + new URL(u).search
  if (seen.has(`${method} ${path}`)) return
  seen.set(`${method} ${path}`, true)
  try {
    const ct = response.headers()['content-type'] ?? ''
    const body = ct.includes('json') ? await response.json() : (await response.text()).slice(0, 200_000)
    writeFileSync(join(OUT, 'api', slug(method, u)), JSON.stringify({ status: response.status(), path, method, body }, null, 2))
  } catch {}
}

const SURFACES = [
  { name: 'tasks-overview', path: '/' },
  { name: 'new-task', path: '/tasks/new' },
  { name: 'workflows', path: '/workflows' },
  { name: 'skills', path: '/skills' },
  { name: 'inbox', path: '/inbox' },
  { name: 'github', path: '/github' },
  { name: 'settings-appearance', path: '/settings/global/appearance' },
  { name: 'settings-agents', path: '/settings/agents' },
  { name: 'settings-webhooks', path: '/settings/webhooks' },
  { name: 'settings-monitoring', path: '/settings/monitoring' },
  { name: 'settings-resources', path: '/settings/global/resources' },
]

const projects = await (await fetch(`${BASE}/api/v1/projects`)).json()
const project = projects.bootProject
const runs = await (await fetch(`${BASE}/api/v1/p/${project}/runs`)).json()
const byStatus = Object.fromEntries(runs.map((r) => [r.status, r.id]))

for (const [status, label] of [['running', 'task-thread-running'], ['waiting', 'task-thread-waiting']]) {
  if (byStatus[status]) SURFACES.push({ name: label, path: `/p/${project}/tasks/${byStatus[status]}` })
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
page.on('response', (r) => void record(r))

for (const s of SURFACES) {
  try {
    await page.goto(`${BASE}${s.path}`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    await page.waitForTimeout(2_500)
    await page.screenshot({ path: join(OUT, 'shots', `${s.name}.png`) })
    console.log(`shot ${s.name}`)
  } catch (err) {
    console.log(`FAIL ${s.name}: ${err.message.split('\n')[0]}`)
  }
}

await browser.close()
console.log(`captured ${seen.size} api responses into ${OUT}`)
