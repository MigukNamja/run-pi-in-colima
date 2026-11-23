import { vi } from 'vitest'

import type { HealthResponse, Runner } from '@open-mercato/cezar-api-client'

import { GITHUB, PROVIDERS_CONNECTED, SKILLS, type SentRequest, THREAD, WORKFLOWS } from './github-test-fixtures'

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Fetch stub in the house style (repo-git.test.tsx): records requests, serves the fixtures,
 *  and lets a test override specific `METHOD path` keys. */
export function stubFetch(
  overrides: Record<string, () => Response | Promise<Response>> = {},
): SentRequest[] {
  const sent: SentRequest[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      sent.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      const override = overrides[`${method} ${path}`]
      if (override) return override()
      if (method === 'GET' && path.startsWith('/api/v1/github/comments/')) return jsonResponse(THREAD)
      if (method === 'GET' && path.startsWith('/api/v1/github/prs/') && path.includes('/changes')) return jsonResponse({
        available: true, number: 137, headSha: '0123456789abcdef0123456789abcdef01234567',
        additions: 3, deletions: 1, truncated: true, reason: 'One patch was omitted.',
        files: [
          { path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed', additions: 3, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' },
          { path: 'logo.png', status: 'modified', additions: 0, deletions: 0, patchUnavailableReason: 'binary' },
        ],
      })
      if (method === 'GET' && path.startsWith('/api/v1/github/checks')) {
        return jsonResponse({ available: true, checks: {} })
      }
      if (method === 'GET' && path.includes('/github/search')) {
        return jsonResponse({ available: true, items: [] })
      }
      if (method === 'GET' && (path === '/api/v1/github' || path.startsWith('/api/v1/github?'))) {
        return jsonResponse(GITHUB)
      }
      if (method === 'GET' && path === '/api/v1/workflows') return jsonResponse(WORKFLOWS)
      if (method === 'GET' && path === '/api/v1/skills') return jsonResponse(SKILLS)
      if (method === 'GET' && path === '/api/v1/providers/status') {
        return jsonResponse(PROVIDERS_CONNECTED)
      }
      if (method === 'GET' && path === '/api/v1/models?runner=codex') return jsonResponse({
        runner: 'codex',
        models: [{
          id: 'gpt-future',
          label: 'gpt-future',
          description: 'Newest',
          reasoningEfforts: [{ id: 'high', description: 'Thorough reasoning' }],
        }],
        source: 'live',
        stale: false,
      })
      if (method === 'GET' && path === '/api/v1/models?runner=claude') return jsonResponse({ runner: 'claude', models: [{ id: 'opus', label: 'opus', description: 'Opus 5' }, { id: 'sonnet', label: 'sonnet', description: 'Sonnet 5' }], source: 'live', stale: false })
      if (path === '/api/v1/models?runner=cursor') return jsonResponse({ runner: 'cursor', models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }], source: 'live', stale: false })
      if (method === 'POST' && path === '/api/v1/runs') {
        return jsonResponse({
          id: 'run-1',
          title: 'queued',
          workflow: 'quick-task',
          task: 't',
          status: 'queued',
          createdAt: '2026-07-15T08:00:00.000Z',
          tokensUsed: 0,
          archived: false,
          steps: [],
        })
      }
      if (method === 'GET' && path === '/api/v1/health') return jsonResponse(health(['claude']))
      if (method === 'GET' && path === '/api/v1/projects') return jsonResponse({ projects: [], bootProject: 'default' })
      return jsonResponse({})
    }),
  )
  return sent
}

/** A typed health fixture — `HealthResponse`, so tsc catches the drift an `unknown` body hides
 *  (the pre-#471 shape silently rotted here until the merge fixed the inbox's copy). */
export const health = (backends: readonly Runner[]): HealthResponse => ({
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  checks: backends.map((name) => ({ name, available: true })),
  defaultRunner: backends[0] ?? 'claude',
  forge: null,
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
})

/** More than one installed backend — the only state that shows the runner pill. */
export const MULTI_BACKEND = () => jsonResponse(health(['claude', 'codex']))
/** Exactly one installed backend — a real single-backend host, not merely absent health. */
export const SINGLE_BACKEND = () => jsonResponse(health(['claude']))
