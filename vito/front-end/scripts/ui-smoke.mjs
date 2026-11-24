#!/usr/bin/env node
import { readFileSync } from 'node:fs'

const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:4399'
const PROJECT = process.env.SMOKE_PROJECT ?? 'workspace'

let chromium
try {
  ({ chromium } = await import('playwright'))
} catch {
  console.error('scripts/ui-smoke.mjs needs playwright, which the sandbox image bakes in at /home/agent/node_modules — rebuild the image: bin/afk.sh --rebuild (AFK) or bin/init-repo.sh . (interactive)')
  process.exit(2)
}

const index = JSON.parse(readFileSync(new URL('../server/fixtures/index.json', import.meta.url), 'utf8'))
const known = new Set(index.fixtures.map((f) => `${f.method} ${f.path}`))

const KNOWN_UPSTREAM_404 = new Map([
  [
    '/runs/new',
    'the new-task route probes a run id of "new"; the real cezar server answers 404 here too (probed 2026-11-08 against 0.19.0-dev) and the page renders its draft state from that',
  ],
])

const PAGES = [
  { name: 'tasks-overview', path: `/p/${PROJECT}/` },
  { name: 'new-task', path: `/p/${PROJECT}/tasks/new` },
  { name: 'workflows', path: `/p/${PROJECT}/workflows` },
  { name: 'skills', path: `/p/${PROJECT}/skills` },
  { name: 'settings-appearance', path: '/settings/global/appearance' },
  { name: 'settings-agents', path: `/p/${PROJECT}/settings/agents` },
]

const browser = await chromium.launch()
const failures = []

function unscoped(pathname) {
  const rest = pathname.replace(/^\/api\/v1/, '')
  const scoped = /^\/p\/[^/]+(\/.*)$/.exec(rest)
  return scoped ? scoped[1] : rest
}

for (const pageDef of PAGES) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const consoleErrors = []
  const apiMisses = []
  let tolerated = 0
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message.slice(0, 300)}`))
  page.on('response', (res) => {
    const u = new URL(res.url())
    if (!u.pathname.startsWith('/api/')) return
    if (res.status() !== 404) return
    const path = unscoped(u.pathname)
    if (KNOWN_UPSTREAM_404.has(path)) {
      tolerated += 1
      return
    }
    if (!known.has(`GET ${path}`)) apiMisses.push(`${res.request().method()} ${u.pathname}`)
  })

  await page.goto(`${BASE}${pageDef.path}`, { waitUntil: 'networkidle', timeout: 30_000 }).catch((err) => {
    failures.push(`${pageDef.name}: navigation failed — ${err.message.split('\n')[0]}`)
  })
  const text = (await page.evaluate(() => document.body.innerText)).trim()
  const root = await page.evaluate(() => document.querySelector('#root')?.childElementCount ?? 0)
  if (root === 0) failures.push(`${pageDef.name}: #root is empty`)
  if (text.length < 40) failures.push(`${pageDef.name}: page text is ${text.length} chars`)
  const resourceFailures = consoleErrors.filter((e) => e.startsWith('Failed to load resource'))
  const otherErrors = consoleErrors.filter((e) => !e.startsWith('Failed to load resource'))
  if (resourceFailures.length > tolerated) {
    for (const err of resourceFailures) failures.push(`${pageDef.name}: console — ${err}`)
  }
  for (const err of [...new Set(otherErrors)]) failures.push(`${pageDef.name}: console — ${err}`)
  for (const miss of [...new Set(apiMisses)]) failures.push(`${pageDef.name}: stub miss — ${miss}`)
  console.log(
    `${pageDef.name}: ${text.length} chars, ${root} root children, ${otherErrors.length} real console errors, ${apiMisses.length} api misses, ${tolerated} tolerated upstream 404s`,
  )
  await page.close()
}

await browser.close()

if (failures.length) {
  console.error(`\n${failures.length} failure(s):`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log('\nui-smoke: every page rendered against the stub with no console errors and no api misses')
