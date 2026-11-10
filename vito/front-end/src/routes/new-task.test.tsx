import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'
import type {
  ConfigResponse,
  HealthResponse,
  ProviderStatusResponse,
  RepoResponse,
  RunnerModelCatalogResponse,
  Skill,
  WorkspaceConfigResponse,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'
import { resetToasts, Toaster } from '@/components/ui/toaster'

import { readDraft, resetDraft, writeDraft } from './new-task-draft'
import { NewTaskRoute } from './new-task'

/**
 * The /new screen against a mocked API: the pi-only composer (no runner pill, model presets from
 * the pi presets, variants gated on git), the EXACT submit bodies (workflow vs skill vs variants —
 * the wire contract with POST /api/v1/runs), the pi start gate (provider status from Vito's own
 * preflight), lastTask persistence, draft survival across unmounts, ?skill/?ref prefill, and the
 * suggested chips.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  resetDraft()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  resetToasts()
  vi.unstubAllGlobals()
})


const HEALTH: HealthResponse = {
  version: '0.1.3',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main' },
  defaultRunner: 'pi',
  checks: [
    { name: 'pi', available: true },
    { name: 'git', available: true, version: '2.43.0' },
  ],
  forge: null,
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

const HEALTH_NO_GIT: HealthResponse = {
  ...HEALTH,
  repo: null,
  checks: [{ name: 'pi', available: true }],
}

/** The steward's whole answer: one row, pi, from its own start preflight. */
const PROVIDERS_CONNECTED: ProviderStatusResponse = {
  providers: [{ provider: 'pi', status: 'connected', enabled: true }],
}

/** The refusal shape: pi disconnected with the reason a real start would print. */
const MODELS_JSON_HINT = 'ERROR: /repo/.sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo)'
const PROVIDERS_REFUSED: ProviderStatusResponse = {
  providers: [{ provider: 'pi', status: 'disconnected', enabled: true, hint: MODELS_JSON_HINT }],
}

const SKILLS: Skill[] = [
  { name: 'om-fix', description: 'Fix an issue end to end', body: '', path: '/p/om-fix.md', source: 'ai' },
  { name: 'deploy', description: 'Deploy from anywhere', body: '', path: '/g/deploy.md', source: 'global' },
]

const WORKFLOWS: WorkflowsResponse = {
  workflows: [
    { name: 'quick-task', description: 'Single step, no gates', source: 'built-in', steps: [] },
    { name: 'fix-and-verify', source: 'built-in', steps: [] },
  ],
  issues: [],
}

const REPO: RepoResponse = {
  info: { root: '/repo', branch: 'main' },
  status: [],
  log: [],
  branches: ['main', 'develop'],
  checkedOutElsewhere: {},
  baseBranch: null,
}

const REPO_NO_GIT: RepoResponse = { info: null, status: [], log: [], branches: [], checkedOutElsewhere: {}, baseBranch: null }

/** The steward's live pi catalog — the host store's ids, verbatim, in the store's order (#518).
 *  An id may carry slashes and colons; the picker never re-splits them. */
const MODELS: RunnerModelCatalogResponse = {
  runner: 'pi',
  source: 'live',
  stale: false,
  models: [
    { id: 'greenpt/glm-5.3-flash', label: 'GLMv5.3f', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'greenpt/deepseek-v4.1-flash', label: 'DSv4.1f', description: '128k ctx · $0.22 in, $1.10 out per M · reasoning' },
    { id: 'greenpt/deepseek-v4.1-flash-1017', label: 'DSv4.1f-1017', description: '128k ctx · $0.36 in, $1.45 out per M · reasoning' },
    { id: 'greenpt/minimax-m2.5', label: 'minimax-m2.5', description: '128k ctx · $0.33 in, $1.32 out per M · reasoning' },
    { id: 'greenpt/glm-5.3', label: 'glm-5.3', description: '128k ctx · $1.10 in, $4.40 out per M · reasoning' },
    { id: 'greenpt/kimi-k3', label: 'kimi-k3', description: '128k ctx · $3.30 in, $16.50 out per M · reasoning' },
    { id: 'kapitsa/qwen3.8-27b', label: 'local Qwen3.8-27B-Q4', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'splash/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M', label: 'local Qwen3.8-27B-Q4', description: '128k ctx · $0.11 in, $0.44 out per M · reasoning' },
    { id: 'tensorx/deepseek/deepseek-v4.1-flash-1017', label: 'tensorx/deepseek/deepseek-v4.1-flash-1017', description: '1M ctx · $0.50 in, $1.50 out per M · reasoning' },
    { id: 'tensorx/z-ai/glm-5.3-flash', label: 'z-ai/glm-5.3-flash', description: '1M ctx · $0.20 in, $0.50 out per M · reasoning' },
    { id: 'tensorx/z-ai/glm-5.3', label: 'z-ai/glm-5.3', description: '1M ctx · $1.75 in, $4.50 out per M · reasoning' },
    { id: 'tensorx/moonshotai/kimi-k3.1-pro', label: 'moonshotai/kimi-k3.1-pro', description: '1M ctx · $3.00 in, $15.00 out per M · reasoning' },
    { id: 'tensorx/qwen/qwen3.8-2.4t-a95b', label: 'qwen/qwen3.8-2.4t-a95b', description: '256k ctx · $2.50 in, $6.00 out per M · reasoning' },
  ],
}

const CONFIG: ConfigResponse = {
  baseBranch: null,
  defaultRunner: 'pi',
  systemPrompt: null,
  branchNaming: null,
  defaultModels: {},
  modelsLocked: false,
  maxParallel: 2,
  memoryLimitMb: null,
  worktreeRetention: 10,
  liveTitleUpdates: null,
  reviewGate: null,
  profile: null, taskWorkspace: null, landing: null, landingBlocked: null, requiredChecks: [], defaultSkill: null, askSkill: null, teamSkills: true,
}

const WORKSPACE_CONFIG: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  agentDefaults: {},
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: null,
  composerDefaults: {
    autonomous: null,
    worktree: null,
    inheritedAutonomous: 'source-dependent',
    inheritedWorktree: true,
  },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true,
    memoryLimitMb: null,
    worktreeRetentionDefault: 10,
  },
}


type Recorded = { method: string; url: string; body?: unknown }
let requests: Recorded[]

function deferredJson<T>() {
  let resolve!: (response: Response) => void
  return {
    fetch: () => new Promise<Response>((done) => { resolve = done }),
    release: (payload: T) =>
      resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
  }
}

function serve(overrides: {
  health?: HealthResponse | (() => Promise<Response>)
  /** Active project's scoped config; health may describe a different boot project. */
  config?: Partial<ConfigResponse> | (() => Promise<Response>)
  workspaceConfig?: WorkspaceConfigResponse
  /** Host authentication state, or a delayed answer for pending/refresh tests. */
  providerStatus?: ProviderStatusResponse | (() => Promise<Response>)
  providerStatusStatus?: number
  skills?: Skill[]
  workflows?: WorkflowsResponse
  repo?: RepoResponse
  /** The live pi model catalog, or a request that never settles (`'pending'`); an error falls
   *  through to the unmocked 404, which is itself the fallback-path case. */
  models?: RunnerModelCatalogResponse | (() => Promise<Response>) | 'pending'
  uiState?: Record<string, unknown>
  /** Non-2xx `GET /api/v1/ui-state` answers (the query-errored path: `data` stays undefined). */
  uiStateStatus?: number
  /** Non-2xx catalog answers, or a request that never settles (`'pending'`). */
  skillsStatus?: number | 'pending'
  workflowsStatus?: number | 'pending'
  deferredPreview?: () => Promise<Response>
  createRun?: unknown
  /** Non-2xx `POST /api/v1/runs` answers (the auto-start failure path). */
  createRunStatus?: number
  /** What `GET /api/v1/launch-key` answers — the bookmarklet auto-start secret. */
  launchKey?: string
} = {}) {
  const data = {
    health: HEALTH,
    config: CONFIG,
    workspaceConfig: WORKSPACE_CONFIG,
    providerStatus: PROVIDERS_CONNECTED,
    providerStatusStatus: 200,
    skills: SKILLS,
    workflows: WORKFLOWS,
    repo: REPO,
    models: MODELS as RunnerModelCatalogResponse | (() => Promise<Response>) | 'pending',
    uiState: {},
    uiStateStatus: 200,
    skillsStatus: 200 as number | 'pending',
    workflowsStatus: 200 as number | 'pending',
    createRun: { id: 'r1' },
    createRunStatus: 201,
    launchKey: 'k-real',
    ...overrides,
  }
  requests = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      if (url.endsWith('/deferred-start/options')) return json({ timeZone: 'UTC', usageReset: { available: true, provider: 'claude' } })
      if (url.endsWith('/deferred-start/preview') && data.deferredPreview) return data.deferredPreview()
      if (url.endsWith('/deferred-start') && method === 'POST') return json({ scheduled: { id: 'd1', requestDigest: 'x', outcome: 'pending', runIds: [] } }, 201)
      if (url === '/api/v1/health') {
        return typeof data.health === 'function' ? data.health() : json(data.health)
      }
      if (url === '/api/v1/providers/status') {
        return typeof data.providerStatus === 'function'
          ? data.providerStatus()
          : json(data.providerStatus, data.providerStatusStatus)
      }
      if (url === '/api/v1/skills') {
        if (data.skillsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.skills, data.skillsStatus)
      }
      if (url === '/api/v1/workflows' && method === 'GET') {
        if (data.workflowsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.workflows, data.workflowsStatus)
      }
      if (url === '/api/v1/repo') return json(data.repo)
      if (url === '/api/v1/models?runner=pi') {
        if (data.models === 'pending') return new Promise<never>(() => {})
        return typeof data.models === 'function' ? data.models() : json(data.models)
      }
      if (url === '/api/v1/launch-key') return json({ key: data.launchKey })
      if (url === '/api/v1/ui-state' && method === 'GET') return json(data.uiState, data.uiStateStatus)
      if (url === '/api/v1/ui-state' && method === 'PUT') return json(body ?? {})
      if (url === '/api/v1/runs' && method === 'POST') return json(data.createRun, data.createRunStatus)
      if (url === '/api/v1/config' && method === 'GET')
        return typeof data.config === 'function'
          ? data.config()
          : json({ ...CONFIG, ...data.config })
      if (url === '/api/v1/config' && method === 'PUT')
        return json({ baseBranch: (body as { baseBranch: string | null }).baseBranch, defaultRunner: 'pi' })
      if (url === '/api/v1/workspace/config' && method === 'GET') return json(data.workspaceConfig)
      return json({ error: `unmocked ${method} ${url}` }, 404)
    }),
  )
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search}</output>
}

function renderNewTask(entry = '/new') {
  const client = createQueryClient()
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/new" element={<NewTaskRoute />} />
          <Route path="/p/:projectId/new" element={<NewTaskRoute />} />
          <Route path="*" element={<div data-testid="elsewhere" />} />
        </Routes>
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...rendered, client }
}

const textarea = () => screen.getByLabelText('Describe a task for the agent') as HTMLTextAreaElement

const pngFile = (name = 'shot.png', bytes: number[] = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/png' })

const paste = (target: HTMLTextAreaElement, files: File[]) =>
  fireEvent.paste(target, {
    clipboardData: {
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    },
  })

const attachmentChips = () => screen.queryAllByLabelText(/^Remove /)
const sourcePill = () => screen.getByRole('button', { name: 'Choose a skill or workflow' })
const location = () => screen.getByTestId('location').textContent

/** Seed the composer draft with a picked source — the ONLY thing that preselects one now.
 *  The persisted `lastTask` deliberately no longer does (see `resolveSource`), which is what
 *  keeps a skill from following the user into every task after the one they picked it for. */
const draftSource = (source: { source: 'skill' | 'workflow'; ref: string }) =>
  writeDraft({ ...readDraft(), source })

/** The pickers resolve once workflows+skills+ui-state answered — wait for the real label.
 *  The default is the EMPTY source pill: `/new` opens with no skill and no workflow picked. */
async function pillReady(label = 'Skill') {
  await waitFor(() => {
    expect(sourcePill().textContent).toContain(label)
    expect(textarea().disabled).toBe(false)
  })
}

const startTask = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(true))
}

const postedBody = () => requests.find((r) => r.method === 'POST' && r.url === '/api/v1/runs')?.body


describe('the hero surface', () => {
  it('offers one Start action without a plan-mode switcher', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(screen.getByRole('button', { name: 'Start task' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Run mode' })).toBeNull()
  })

  it('renders the hero in the onboarding grammar: title, subtitle, a plain violet surface, and focus lands in the textarea', async () => {
    serve()
    renderNewTask()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('What should the agent work on?')
    expect(screen.getByText('Runs in an isolated worktree — review everything before it lands.')).toBeTruthy()
    expect(document.querySelector('[data-route="new"]')?.hasAttribute('data-onboarding')).toBe(true)
    expect(document.querySelector('[data-route="new"] [data-slot="twinkle-backdrop"]')).toBeNull()
    await pillReady()
    await waitFor(() => expect(document.activeElement).toBe(textarea()))
  })

  it('suggested chips fill the textarea (and only fill — no fetch, no navigation)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    const chips = document.querySelectorAll('[data-slot="suggested-chip"]')
    expect(chips.length).toBe(3)
    fireEvent.click(chips[0] as HTMLElement)
    expect(textarea().value).toContain('failing or flaky test')
    expect(requests.some((r) => r.method === 'POST')).toBe(false)
    expect(location()).toBe('/new')
  })

  it('starts an attachment-only task: empty task text, the attachment in images (telemetry 18c930de)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    paste(textarea(), [pngFile()])
    await waitFor(() => expect(attachmentChips()).toHaveLength(1))

    await startTask()

    const body = postedBody() as { task: string; images?: unknown[] }
    expect(body.task).toBe('')
    expect(body.images).toHaveLength(1)
  })
})


describe('picker data flows', () => {
  it('hides the runner pill on a single-backend host (legacy rule)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull()
  })

  it('the model pill offers the store: auto first, then the host store ids verbatim (#518)', async () => {
    serve()
    renderNewTask()
    await pillReady()

    const modelPill = () => document.querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(modelPill().textContent).toContain('auto')
    fireEvent.pointerDown(modelPill())
    const options = await screen.findAllByRole('menuitemradio')
    const names = options.map((o) => o.textContent)
    expect(names).toHaveLength(14)
    expect(names[0]).toContain('auto')
    expect(names[1]).toContain('GLMv5.3f')
    expect(names).toContain('tensorx/qwen/qwen3.8-2.4t-a95b')
    expect(names).not.toContain(expect.stringContaining('gpt-5.1'))
    expect(names).not.toContain(expect.stringContaining('claude-opus-4.8'))
    fireEvent.click(options.find((o) => o.textContent?.includes('qwen3.8-2.4t-a95b')) as HTMLElement)
    await waitFor(() => expect(modelPill().textContent).toContain('qwen3.8-2.4t-a95b'))
    fireEvent.change(textarea(), { target: { value: 'Pin the pi model' } })
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'pi', model: 'tensorx/qwen/qwen3.8-2.4t-a95b' })
  })

  it('the model pill falls back to auto alone while the store is unreachable, and never resurrects the removed presets', async () => {
    serve({ models: { runner: 'pi', models: [], source: 'unavailable', stale: false } })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('auto')])
    expect(screen.queryByText('Latest pi models unavailable')).not.toBeNull()
  })

  it('the model pill names a stale catalog, and keeps the store ids it already answered with', async () => {
    serve({ models: { ...MODELS, stale: true } })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    expect(screen.queryByText('Using cached pi model list')).not.toBeNull()
  })

  it('drops a persisted model preset that belongs to another runner', async () => {
    writeDraft({
      text: '', source: null, model: 'opus', reasoningEffort: null, variants: 1,
      worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
    })
    serve()
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.some((option) => option.textContent?.includes('Deep reasoning'))).toBe(false)
  })

  describe('the run-mode note (#793)', () => {
    const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

    it('promises isolation only while the run will actually get a worktree', async () => {
      serve()
      renderNewTask()
      await pillReady()
      expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')

      fireEvent.click(document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement)
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })

    it('explains a non-git folder rather than warning about a checkout', async () => {
      serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
      renderNewTask()
      await pillReady()
      expect(note())
        .toBe('Runs in place — no git repository detected, so there is no worktree to isolate in.')
    })

    it('follows the workspace Worktree-off policy, not just an explicit click', async () => {
      serve({
        workspaceConfig: {
          ...WORKSPACE_CONFIG,
          composerDefaults: { ...WORKSPACE_CONFIG.composerDefaults!, inheritedWorktree: false },
        },
      })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })
  })

  it('gates variants on git: no repo → pill disabled with the honest reason, base pill gone', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
    renderNewTask()
    await pillReady()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(true)
    expect(pill.title).toContain('need a git repository')
    expect(document.querySelector('[data-slot="base-pill"]')).toBeNull()
  })

  it('gates variants on the project repo, not the boot folder: boot without git still offers worktrees', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO })
    renderNewTask()
    await pillReady()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(false)
    expect(document.querySelector('[data-slot="worktree-toggle"]')).not.toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Fix the composer git detection' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it('base branch pill shows config default (falling back to the checkout) and PUTs /api/v1/config', async () => {
    serve({ repo: { ...REPO, baseBranch: 'develop' } })
    renderNewTask()
    await pillReady()
    const basePill = () => document.querySelector('[data-slot="base-pill"]') as HTMLElement
    await waitFor(() => expect(basePill()).not.toBeNull())
    expect(basePill().textContent).toContain('base: develop')

    fireEvent.pointerDown(basePill())
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining('follow checked-out branch (main)'),
      expect.stringContaining('main'),
      expect.stringContaining('develop'),
    ])
    fireEvent.click(options[0] as HTMLElement)
    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/config')).toBe(true),
    )
    expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/config')?.body).toEqual({
      baseBranch: null,
    })
  })

  it('filters base branches by name', async () => {
    serve({ repo: { ...REPO, branches: ['main', 'develop', 'feature/searchable-base'] } })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const search = await screen.findByRole('searchbox', { name: 'Search branches…' })
    fireEvent.change(search, { target: { value: 'searchable' } })

    expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      expect.stringContaining('feature/searchable-base'),
    ])
    expect(screen.queryByText('develop')).toBeNull()

    fireEvent.change(search, { target: { value: 'missing' } })
    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(screen.getByText('No branches found.')).not.toBeNull()

    fireEvent.keyDown(search, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search branches…' })).toBeNull())
    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const reopenedSearch = await screen.findByRole('searchbox', { name: 'Search branches…' })
    expect((reopenedSearch as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(4)
  })

  it('opens with NOTHING picked, whatever the last run used', async () => {
    serve({ uiState: { lastTask: { source: 'skill', ref: 'om-fix' } } })
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(sourcePill().textContent).not.toContain('om-fix')
  })

  it('preselects the draft pick, and drops it when the catalog no longer has it', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    cleanup()
    resetDraft()
    draftSource({ source: 'skill', ref: 'deleted-skill' })
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })

  it('the source menu groups: Project skills (bold), Workflows, Global last', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')

    const options = [...document.querySelectorAll('[data-slot="source-option"]')]
    expect(options.map((o) => o.getAttribute('data-source-kind'))).toEqual([
      'none', 'skill', 'workflow', 'skill',
    ])
    expect(options.map((o) => o.getAttribute('data-source-ref'))).toEqual([
      null, 'om-fix', 'fix-and-verify', 'deploy',
    ])
    expect(options[0]!.textContent).toContain('No skill')
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent)
    expect(headings).toEqual(['Project skills', 'Workflows', 'Global'])
  })

  it('multi-keyword search: "fix issue" matches om-fix via hyphen-split keywords (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    fireEvent.change(input, { target: { value: 'fix issue' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.some((o) => o.getAttribute('data-source-ref') === 'om-fix')).toBe(true)
    })
  })

  it('multi-keyword search hides items that do not match all words (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    fireEvent.change(input, { target: { value: 'deploy fix' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible).toHaveLength(0)
    })
  })
})


describe('clearing the picked skill or workflow', () => {
  const clearButton = () => document.querySelector<HTMLButtonElement>('[data-slot="source-pill-clear"]')
  const openMenu = async () => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
  }
  const option = (kind: string, ref?: string) =>
    document.querySelector<HTMLElement>(
      ref === undefined
        ? `[data-slot="source-option"][data-source-kind="${kind}"]`
        : `[data-slot="source-option"][data-source-kind="${kind}"][data-source-ref="${ref}"]`,
    )

  it('the ✕ clears in one click, without opening the menu', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    expect(clearButton()?.getAttribute('aria-label')).toBe('Clear the skill om-fix')
    fireEvent.click(clearButton()!)

    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
    expect(screen.queryByPlaceholderText('search skills & workflows…')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Ship it plain' } })
    await startTask()
    expect(postedBody()).toEqual({ task: 'Ship it plain', workflow: 'quick-task', runner: 'pi' })
  })

  it('offers no ✕ while nothing is picked — there is nothing to clear', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(clearButton()).toBeNull()
  })

  it('Backspace on the focused pill clears it, like a token in a tag field', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace' })
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('leaves the pill alone on ⌘/Ctrl+Backspace — that is a text gesture, not a picker one', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace', metaKey: true })
    expect(sourcePill().getAttribute('data-source-kind')).toBe('skill')
  })

  it('picking the SELECTED row again clears it — for a skill and for a workflow', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    fireEvent.click(option('skill', 'om-fix')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))

    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('the "No skill" row clears the picker, and answers to a search for quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    const input = screen.getByPlaceholderText('search skills & workflows…')
    fireEvent.change(input, { target: { value: 'quick' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.map((o) => o.getAttribute('data-source-kind'))).toEqual(['none'])
    })

    fireEvent.click(option('none')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('a cleared pill stays cleared for the NEXT task, and the started one is not remembered', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-2' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix it with the skill' } })
    await startTask()
    await waitFor(() => expect(location()).toBe('/tasks/run-2'))

    cleanup()
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })
})


describe('the pi start gate', () => {
  it('keeps a pending status honest without claiming that pi is missing', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask()

    await waitFor(() => expect(sourcePill().textContent).toContain('Skill'))
    expect(textarea().disabled).toBe(true)
    expect(textarea().placeholder).toBe('Checking that pi can start…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
    expect(document.body.textContent).not.toContain('pi cannot start')

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
  })

  it('disables Start and explains why when the steward refuses pi, linking to provider settings', async () => {
    serve({ providerStatus: PROVIDERS_REFUSED })
    renderNewTask('/p/acme/new')

    await waitFor(() => expect(textarea().placeholder).toBe(`pi cannot start: ${MODELS_JSON_HINT}`))
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/p/acme/settings/agents#providers',
    )
  })

  it('disables submission when the status answer errors', async () => {
    serve({ providerStatusStatus: 404 })
    renderNewTask()

    await waitFor(() => expect(textarea().placeholder).toBe('Could not check whether pi can start.'))
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Configure providers' }).getAttribute('href')).toBe(
      '/settings/agents#providers',
    )
  })

  it('pi connected is the whole gate: no runner pill, no account pill, Start enabled', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="account-pill"]')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Use the only runner there is' } })
    expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('the body names pi even while boot health is still pending — the runner is not a discovery question', async () => {
    const delayedHealth = deferredJson<HealthResponse>()
    serve({ health: delayedHealth.fetch })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Start before health resolves' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).runner).toBe('pi')
    delayedHealth.release(HEALTH)
  })

  it('a status refresh enables an already-open form without a reload', async () => {
    let current = PROVIDERS_REFUSED
    serve({
      providerStatus: () =>
        Promise.resolve(
          new Response(JSON.stringify(current), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    })
    const { client } = renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(true))

    current = PROVIDERS_CONNECTED
    await client.invalidateQueries({ queryKey: workspaceQueryKeys.providerStatus })
    await waitFor(() => expect(textarea().disabled).toBe(false))
  })
})


describe('submit', () => {
  it('a SKILL source posts the one-step inline chain and persists lastTask, then navigates', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-9' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Fix the flaky worktree test',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
      autonomous: true,
      runner: 'pi',
    })
    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        lastTask: { source: 'skill', ref: 'om-fix' },
        recentSources: [{ source: 'skill', ref: 'om-fix' }],
        lastGenerateFollowups: true,
        skillUsage: { 'om-fix': 1 },
      }),
    )
  })

  it('a SKILL run with ui-state unavailable omits skillUsage rather than wiping the map', async () => {
    writeDraft({
      text: '', source: { source: 'skill', ref: 'om-fix' }, model: null, reasoningEffort: null,
      variants: 1, worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
    })
    serve({ createRun: { id: 'run-9' }, uiStateStatus: 404 })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    const put = requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
    expect(put?.body).not.toHaveProperty('skillUsage')
  })

  it('a FAILED skills fetch still starts the drafted workflow — never "Still loading"', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({ skillsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify', runner: 'pi' })
    expect(screen.queryByText(/Still loading workflows and skills/)).toBeNull()
  })

  it('a FAILED catalog keeps the drafted skill instead of swapping in quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skillsStatus: 404, workflowsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Fix it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toMatchObject({ task: 'Fix it', steps: [expect.objectContaining({ skill: 'om-fix' })] })
  })

  it('Start stays disabled while the catalog is still loading', async () => {
    serve({ workflowsStatus: 'pending' })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })

    expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(true)
  })

  it('a WORKFLOW source posts { workflow, task }', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify', runner: 'pi' })
  })

  it('NO source posts the plain quick-task, records lastTask:null and no recency entry', async () => {
    serve({ createRun: { id: 'run-plain' } })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'quick-task', runner: 'pi' })
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        lastTask: null,
        lastGenerateFollowups: true,
      }),
    )
  })

  it('posts worktree:false after opt-out for every single-step source shape', async () => {
    const cases: Array<{
      label: string
      source?: { source: 'skill' | 'workflow'; ref: string }
      overrides: NonNullable<Parameters<typeof serve>[0]>
      expected: Record<string, unknown>
    }> = [
      {
        label: 'Skill',
        overrides: {},
        expected: { workflow: 'quick-task' },
      },
      {
        label: 'om-fix',
        source: { source: 'skill', ref: 'om-fix' },
        overrides: {},
        expected: { steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }] },
      },
      {
        label: 'one-step',
        source: { source: 'workflow', ref: 'one-step' },
        overrides: {
          workflows: {
            workflows: [
              ...WORKFLOWS.workflows,
              { name: 'one-step', source: 'file', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] },
            ],
            issues: [],
          },
        },
        expected: { workflow: 'one-step' },
      },
    ]

    for (const testCase of cases) {
      cleanup()
      resetDraft()
      if (testCase.source) draftSource(testCase.source)
      serve(testCase.overrides)
      renderNewTask()
      await pillReady(testCase.label)
      const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
      fireEvent.click(worktree)
      expect(worktree.getAttribute('aria-checked')).toBe('false')
      fireEvent.change(textarea(), { target: { value: `Run ${testCase.label} in place` } })
      await startTask()
      expect(postedBody()).toMatchObject({ ...testCase.expected, worktree: false })
    }
  })

  it('carries an inherited Worktree-off policy into the submitted payload', async () => {
    serve({
      workspaceConfig: {
        ...WORKSPACE_CONFIG,
        composerDefaults: {
          ...WORKSPACE_CONFIG.composerDefaults!,
          inheritedWorktree: false,
        },
      },
    })
    renderNewTask()
    await pillReady()
    const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
    expect(worktree.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'Use the environment seed' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'quick-task', worktree: false })
  })

  it('picking a model and ×2 variants rides along; {runs} answer navigates to the FIRST variant', async () => {
    serve({ createRun: { runs: [{ id: 'v-a' }, { id: 'v-b' }] } })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('claude-sonnet-5')) as HTMLElement)
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))

    fireEvent.pointerDown(document.querySelector('[data-slot="variants-pill"]') as HTMLElement)
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('×2')) as HTMLElement)
    await waitFor(() =>
      expect((document.querySelector('[data-slot="variants-pill"]') as HTMLElement).textContent).toContain('×2'),
    )

    fireEvent.change(textarea(), { target: { value: 'Race two attempts' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Race two attempts',
      workflow: 'quick-task',
      model: 'anthropic/claude-sonnet-5',
      variants: 2,
      runner: 'pi',
    })
    await waitFor(() => expect(location()).toBe('/tasks/v-a'))
  })

  it('shows a locked native default but omits it from the direct run request', async () => {
    serve({
      config: {
        defaultModels: { pi: 'greenpt/glm-5.3-flash' },
        modelsLocked: true,
      },
    })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('GLMv5.3f'))
    expect(modelPill.tagName).toBe('SPAN')
    expect(modelPill.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()

    fireEvent.change(textarea(), { target: { value: 'Use native settings' } })
    await startTask()
    expect(postedBody()).toEqual({
      task: 'Use native settings',
      workflow: 'quick-task',
      runner: 'pi',
    })
  })

  it('always sends runner:"pi" — the composer never asks which agent', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'the one runner' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).runner).toBe('pi')
  })

  it('defaults follow-up generation on, but posts and remembers an explicit opt-out', async () => {
    serve()
    renderNewTask()
    await pillReady()
    const toggle = document.querySelector(
      '[data-slot="generate-followups-toggle"]',
    ) as HTMLButtonElement
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'No follow-up inbox items' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toMatchObject({
        lastGenerateFollowups: false,
      }),
    )
  })

  it('uses the remembered follow-up preference when the draft has no choice', async () => {
    serve({ uiState: { lastGenerateFollowups: false } })
    renderNewTask()
    await pillReady()
    expect(
      document
        .querySelector('[data-slot="generate-followups-toggle"]')
        ?.getAttribute('aria-checked'),
    ).toBe('false')
  })

  it('applies an interactive skill hint to untouched controls while keeping both overridable', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skills: [{ ...SKILLS[0]!, interactive: true }, SKILLS[1]!] })
    renderNewTask()
    await pillReady('om-fix')

    const autonomous = document.querySelector(
      '[data-slot="autonomous-toggle"]',
    ) as HTMLButtonElement
    const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
    expect(autonomous.getAttribute('aria-checked')).toBe('false')
    expect(worktree.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(/recommends an interactive run in the current checkout/i)).toBeTruthy()

    fireEvent.click(autonomous)
    fireEvent.click(worktree)
    expect(autonomous.getAttribute('aria-checked')).toBe('true')
    expect(worktree.getAttribute('aria-checked')).toBe('true')
  })

  it('lets a multi-step workflow opt out and submits worktree:false', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({
      workflows: {
        workflows: [
          WORKFLOWS.workflows[0]!,
          {
            name: 'fix-and-verify',
            source: 'file',
            steps: [
              { id: 'fix', name: 'Fix', prompt: '{{task}}' },
              { id: 'verify', name: 'Verify', command: 'npm test' },
            ],
          },
        ],
        issues: [],
      },
    })
    renderNewTask()
    await pillReady('fix-and-verify')

    const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
    expect(worktree.disabled).toBe(false)
    fireEvent.click(worktree)
    expect(worktree.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'Run the whole workflow in place' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'fix-and-verify', worktree: false })
  })

  const inboxOffHealth: HealthResponse = {
    ...HEALTH,
    capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
  }
  const followupsToggle = () =>
    document.querySelector('[data-slot="generate-followups-toggle"]')

  it('hides the follow-up toggle when the server has the inbox off', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())
    expect(document.querySelector('[data-slot="autonomous-toggle"]')).not.toBeNull()
  })

  it('posts generateFollowups:false from an inbox-less server', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'No inbox on this server' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
  })

  it('does not overwrite the remembered preference it never offered', async () => {
    serve({ health: inboxOffHealth, uiState: { lastGenerateFollowups: true } })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'Leave my preference alone' } })
    await startTask()

    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(true),
    )
    const persisted = requests
      .filter((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
      .map((r) => r.body as Record<string, unknown>)
    for (const body of persisted) expect(body).not.toHaveProperty('lastGenerateFollowups')
  })

})


describe('drafts and prefill', () => {
  it('text and picker choices survive an unmount/remount (navigation away and back)', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'half-written thought' } })
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector('[data-source-ref="fix-and-verify"]') as HTMLElement)
    await pillReady('fix-and-verify')
    first.unmount()

    renderNewTask()
    await pillReady('fix-and-verify')
    expect(textarea().value).toBe('half-written thought')
  })

  it('?skill=&ref= prefill: ref becomes the text, the skill is selected — beating the draft', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'stale draft' } })
    first.unmount()

    renderNewTask('/new?skill=deploy&ref=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F5&auto=1&key=whatever')
    await pillReady('deploy')
    expect(textarea().value).toBe('https://github.com/o/r/issues/5')
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
  })

  it('?todo= prefill: the entry id rides along to POST /api/v1/runs so the inbox entry is marked', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBe('t1')
  })

  it('a plain launch (no ?todo=) sends no todoId — the inbox is left alone', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'unrelated task' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBeUndefined()
  })

  it('carries todoId even when follow-up generation is switched off', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    fireEvent.click(
      document.querySelector('[data-slot="generate-followups-toggle"]') as HTMLElement,
    )
    await startTask()

    const body = postedBody() as Record<string, unknown>
    expect(body.todoId).toBe('t1')
    expect(body.generateFollowups).toBe(false)
  })

  it('submit spends the draft text', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'send me' } })
    await startTask()
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    renderNewTask()
    expect(textarea().value).toBe('')
  })
})


describe('bookmarklet auto-start', () => {
  const runsPosted = () => requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/runs')
  const keyFetched = () => requests.some((r) => r.method === 'GET' && r.url === '/api/v1/launch-key')

  it('waits for provider status before a valid signed bookmarklet starts', async () => {
    let release!: (response: Response) => void
    serve({
      providerStatus: () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() =>
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    release(
      new Response(JSON.stringify(PROVIDERS_CONNECTED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted()).toHaveLength(1)
  })

  it('waits for project config, then keeps an untouched project-default runner implicit', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({
      config: delayedConfig.fetch,
      providerStatus: delayedProviders.fetch,
    })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release(CONFIG)
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((request) => request.body)).toEqual([
      {
        task: 'hello',
        steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }],
      },
    ])
  })

  it('waits for project config and keeps the form when that default is unavailable', async () => {
    const delayedConfig = deferredJson<ConfigResponse>()
    const delayedProviders = deferredJson<ProviderStatusResponse>()
    serve({ config: delayedConfig.fetch, providerStatus: delayedProviders.fetch })
    const { client } = renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => {
      expect(requests.some((request) => request.url === '/api/v1/config')).toBe(true)
      expect(requests.some((request) => request.url === '/api/v1/providers/status')).toBe(true)
    })
    await act(async () => {
      delayedProviders.release(PROVIDERS_CONNECTED)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('success'),
    )
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)

    delayedConfig.release({ ...CONFIG, defaultRunner: 'codex' })
    await waitFor(() => expect(textarea().value).toBe('hello'))
    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('valid key + auto=1 + skill/ref → starts unattended with the exact legacy body, then the thread', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    expect(keyFetched()).toBe(true)
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'deploy', skill: 'deploy', prompt: '{{task}}' }] },
    ])
    expect(location()).toBe('/tasks/r1')
    expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(false)
  })

  it('keeps the prefilled composer when the saved server default is disconnected', async () => {
    serve({ providerStatus: PROVIDERS_REFUSED })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer when the saved server default is disabled', async () => {
    serve({
      providerStatus: {
        providers: [{ provider: 'pi', status: 'connected', enabled: false }],
      },
    })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(textarea().value).toBe('hello'))

    expect(runsPosted()).toHaveLength(0)
    expect(screen.queryByTestId('elsewhere')).toBeNull()
  })

  it('keeps the prefilled composer disabled and does not POST when the preflight refuses pi', async () => {
    serve({ providerStatus: PROVIDERS_REFUSED })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')

    await waitFor(() => expect(textarea().placeholder).toBe(`pi cannot start: ${MODELS_JSON_HINT}`))
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(screen.getByRole('link', { name: 'Configure providers' })).toBeTruthy()
  })

  it('ref only (no skill) + valid key → quick-task, exactly like legacy', async () => {
    serve()
    renderNewTask('/new?ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('the legacy `task` alias for ref still auto-starts', async () => {
    serve()
    renderNewTask('/new?task=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('an unknown skill with a valid key STILL starts (legacy never validated it client-side)', async () => {
    serve()
    renderNewTask('/new?skill=ghost&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'ghost', skill: 'ghost', prompt: '{{task}}' }] },
    ])
  })

  it('wrong key + auto=1 → blocked: prefill, a toast, focus on Start, no run, key never rendered', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')

    expect(keyFetched()).toBe(true)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start task' })),
    )
  })

  it('missing key + auto=1 → the same blocked path', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
  })

  it('valid key WITHOUT auto=1 → prefill + toast, the key is not even fetched', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&key=k-real')
    await pillReady('deploy')
    await screen.findByText('Prefilled from link — review and press Start')
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
  })

  it('the generic launcher link (auto=0&key=&ref=, no skill) prefills — never starts', async () => {
    serve()
    renderNewTask('/new?auto=0&key=k-real&ref=hello')
    await pillReady()
    await screen.findByText('Prefilled from link — review and press Start')
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(keyFetched()).toBe(false)
  })

  it('an unknown skill on the prefill path → honest toast + the legacy quick-task embedding', async () => {
    serve()
    renderNewTask('/new?skill=ghost&ref=hello')
    await screen.findByText('Unknown skill "ghost" — prefilled for quick-task; review and press Start')
    expect(textarea().value).toBe('Use the "ghost" skill on: hello')
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(runsPosted()).toHaveLength(0)
  })

  it('a failed unattended POST falls back to the prefilled composer with the reason', async () => {
    serve({ createRun: { error: 'boom' }, createRunStatus: 500 })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await screen.findByText('Auto-start failed: boom — review and press Start')
    expect(runsPosted()).toHaveLength(1)
    expect(textarea().value).toBe('hello')
    expect(location()).toBe('/new')
  })

  it('cleans the sensitive params from the URL immediately (legacy history.replaceState)', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await waitFor(() => expect(location()).toBe('/new'))
  })

  it('cleans the URL on plain prefill links too', async () => {
    serve()
    renderNewTask('/new?ref=hello')
    await waitFor(() => expect(location()).toBe('/new'))
  })
})


describe('prompt templates on the new-task composer', () => {
  const ASSIGNED = [
    { id: 'assigned', label: 'Fix rules', text: 'Follow the fix rules.', skills: ['om-fix'] },
    { id: 'manual', label: 'Manual', text: 'Never auto.' },
  ]

  const templateTrigger = () => screen.getByRole('button', { name: 'Insert a prompt template' })
  const option = (id: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-option"][data-template="${id}"]`)

  const pickSource = async (ref: string) => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector(`[data-slot="source-option"][data-source-ref="${ref}"]`)!)
  }

  it('the trigger is icon-only here — the footer pill row is already full', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(templateTrigger().textContent).toBe('')
    expect(templateTrigger().querySelector('svg')).not.toBeNull()
  })

  it('inserts a template into the composer draft at the caret', async () => {
    serve()
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    fireEvent.click(templateTrigger())
    await waitFor(() => expect(option('add-tests')).not.toBeNull())
    fireEvent.click(option('add-tests')!)

    await waitFor(() =>
      expect(textarea().value).toBe('Ship it\n\nAlso add or update tests covering this change.'),
    )
  })

  it('picking a skill auto-applies the templates assigned to it into an empty composer', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))
  })

  it('switching to a skill with nothing assigned takes the auto-applied text back out', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await pickSource('deploy')
    await waitFor(() => expect(textarea().value).toBe(''))
  })

  it('NEVER overwrites a draft the user already typed', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'my own words' } })
    await pickSource('om-fix')

    await waitFor(() => expect(sourcePill().textContent).toContain('om-fix'))
    expect(textarea().value).toBe('my own words')
  })

  it('a workflow never auto-applies — assignment is a skill concept', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('fix-and-verify')
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    expect(textarea().value).toBe('')
  })

  it('the auto-applied text is what actually gets submitted', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await startTask()
    expect(postedBody()).toMatchObject({
      task: 'Follow the fix rules.',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
    })
  })
})


describe('the Dispatch toggle', () => {
  const HEALTH_DISPATCH: HealthResponse = {
    ...HEALTH,
    capabilities: { ...HEALTH.capabilities, dispatch: true },
  }
  const dispatchToggle = () =>
    document.querySelector('[data-slot="dispatch-toggle"]') as HTMLButtonElement | null
  const worktreeToggle = () =>
    document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
  const autonomousToggle = () =>
    document.querySelector('[data-slot="autonomous-toggle"]') as HTMLButtonElement
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent
  const hint = () => document.querySelector('[data-slot="dispatch-hint"]')
  const settings = () => document.querySelector('[data-slot="dispatch-settings"]')
  /** The desktop split pill's chevron — the settings route a mouse actually has. */
  const settingsTrigger = () =>
    document.querySelector('[data-slot="dispatch-settings-trigger"]') as HTMLButtonElement | null

  /** Render with dispatch on the server and wait for the icon to be there. */
  async function readyWithDispatch(overrides: Parameters<typeof serve>[0] = {}) {
    serve({ health: HEALTH_DISPATCH, ...overrides })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(dispatchToggle()).not.toBeNull())
    return dispatchToggle()!
  }

  /** Hold the icon past the long-press delay. Fake timers only for the hold itself — the
   *  rest of the harness (`waitFor`, react-query) runs on real ones. */
  function longPress(target: HTMLElement) {
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(target, { button: 0, clientX: 5, clientY: 5 })
      act(() => vi.advanceTimersByTime(500))
    } finally {
      vi.useRealTimers()
    }
    fireEvent.pointerUp(target)
    fireEvent.click(target)
  }

  it('is hidden while the server has dispatch off, and sends nothing', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(dispatchToggle()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('renders off by default when the capability is on; off sends no dispatch key', async () => {
    const toggle = await readyWithDispatch()
    expect(toggle.getAttribute('role')).toBe('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Dispatch')
    expect(hint()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Still a plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('a tap turns it on: hint, forced worktree, autonomous by default, and the bare `{}` on the wire', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    expect(hint()?.textContent).toContain('Dispatch is on.')
    expect(hint()?.textContent).toContain('Long-press the icon for limits.')
    expect(note()).toBe('Runs on its own and fans work out to subtasks — it will not pause for you.')

    expect(worktreeToggle().disabled).toBe(true)
    expect(worktreeToggle().getAttribute('aria-checked')).toBe('true')
    expect(worktreeToggle().title).toBe("Dispatch forks this task's commits — subtasks need a worktree")
    expect(autonomousToggle().getAttribute('aria-checked')).toBe('true')

    fireEvent.change(textarea(), { target: { value: 'Review every open PR' } })
    await startTask()
    const body = postedBody() as Record<string, unknown>
    expect(body.dispatch).toEqual({})
    expect(body).not.toHaveProperty('worktree')
    expect(body.autonomous).toBe(true)
  })

  it('an explicit Autonomous off survives dispatch, and the note says so', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    fireEvent.click(autonomousToggle())
    expect(autonomousToggle().getAttribute('aria-checked')).toBe('false')
    expect(note()).toBe('Fans work out to subtasks in isolated worktrees.')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(hint()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')
  })

  it('on desktop the chevron opens the settings without toggling; limits set there turn it on and ride the body', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    fireEvent.change(screen.getByLabelText('Max subtasks'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('In flight at once'), { target: { value: '2' } })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(hint()).not.toBeNull()
    expect(readDraft().dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })

    fireEvent.change(textarea(), { target: { value: 'Fan out the review' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })
  })

  it('the dispatch settings offer pi as the only subtask runner, with the store as its models', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    const runner = screen.getByLabelText('Subtask runner') as HTMLSelectElement
    expect(Array.from(runner.options).map((o) => o.value)).toEqual(['', 'pi'])
    const model = () => screen.getByLabelText('Subtask model') as HTMLSelectElement
    await waitFor(() =>
      expect(Array.from(model().options).map((o) => o.value)).toEqual([
        '',
        ...MODELS.models.map((m) => m.id),
      ]),
    )

    fireEvent.change(model(), { target: { value: 'tensorx/qwen/qwen3.8-2.4t-a95b' } })
    expect(readDraft().dispatch).toEqual({ model: 'tensorx/qwen/qwen3.8-2.4t-a95b' })
    fireEvent.change(screen.getByLabelText('Budget per subtask'), { target: { value: '2.5' } })
    expect(readDraft().dispatch).toEqual({ model: 'tensorx/qwen/qwen3.8-2.4t-a95b', budgetUsd: 2.5 })

    fireEvent.change(runner, { target: { value: '' } })
    expect(readDraft().dispatch).toEqual({ budgetUsd: 2.5 })

    fireEvent.click(document.querySelector('[data-slot="dispatch-settings-switch"]')!)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(readDraft().dispatch).toBeNull()
  })

  it('the keyboard reaches the settings with ArrowDown', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.keyDown(toggle, { key: 'ArrowDown' })
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('on a phone the settings are a bottom sheet, not a popover', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query !== '(min-width: 768px)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
      })),
    )
    const toggle = await readyWithDispatch()
    expect(settingsTrigger()).toBeNull()
    longPress(toggle)
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(settings()?.getAttribute('data-slot')).toBe('dispatch-settings')
    expect(document.querySelector('[data-slot="sheet-overlay"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()

    expect(settings()?.className).toContain('pt-16')
  })

  it('survives a remount through the draft, and is dropped when the server no longer offers it', async () => {
    const first = await readyWithDispatch()
    fireEvent.click(first)
    expect(readDraft().dispatch).toEqual({})
    cleanup()

    serve()
    renderNewTask()
    await pillReady()
    expect(dispatchToggle()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    fireEvent.change(textarea(), { target: { value: 'Server says no' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })
})

describe('trunk-based projects (spec 2026-10-20-trunk-based-projects)', () => {
  const TRUNK_SKILLS: Skill[] = [
    ...SKILLS,
    { name: 'ingest', description: 'File a note', body: '', path: '/p/ingest.md', source: 'ai' },
    { name: 'ask', description: 'Answer from the notes', body: '', path: '/p/ask.md', source: 'ai' },
  ]
  const TRUNK_CONFIG: Partial<ConfigResponse> = {
    profile: 'trunk',
    taskWorkspace: 'in-place',
    landing: 'auto',
    defaultSkill: 'ingest',
    askSkill: 'ask',
  }
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

  it('files a note in place with the default skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    expect(note()).toContain('review the changes, then Commit lands them on the base branch')
    fireEvent.change(textarea(), { target: { value: '1on1 with Bjorn, I owe him the deck by Friday' } })
    await startTask()
    expect(postedBody()).toMatchObject({
      worktree: false,
      steps: [{ skill: 'ingest' }],
    })
    expect(postedBody()).not.toHaveProperty('readOnly')
    expect(postedBody()).not.toHaveProperty('autonomous')
  })

  it('asks a question read-only with the Ask skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    fireEvent.change(textarea(), { target: { value: "what's open with Daniel?" } })
    await waitFor(() => expect(document.querySelector('[data-slot="ask-toggle"]')?.getAttribute('aria-checked')).toBe('true'))
    expect(document.querySelector('[data-slot="worktree-toggle"]')).toBeNull()
    await startTask()
    expect(postedBody()).toMatchObject({ readOnly: true, steps: [{ skill: 'ask' }] })
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it('lets the project default win over a Worktree choice remembered from before it changed', async () => {
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ worktree: true }))
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    const chip = () => document.querySelector('[data-slot="worktree-toggle"]')
    expect(chip()?.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(chip() as HTMLButtonElement)
    await waitFor(() => expect(chip()?.getAttribute('aria-checked')).toBe('true'))
  })

  it('leaves a branch-per-task project without the Ask chip', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="ask-toggle"]')).toBeNull()
  })
})

it.each([['trailing space', 'Later '], ['trailing newline', 'Later\n']])('schedules a checked prompt with a %s', async (_, text) => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  await waitFor(() => expect(send().disabled).toBe(false), { timeout: 3000 })
  fireEvent.click(send())
  await waitFor(() => expect(requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))).toBeTruthy())
  const created = requests.find(r => r.method === 'POST' && r.url.endsWith('/deferred-start'))!
  expect((created.body as { task: { task: string } }).task.task).toBe('Later')
  const preview = requests.find(r => r.url.endsWith('/deferred-start/preview'))!
  expect((preview.body as { task: { task: string } }).task.task).toBe('Later')
})

it('puts the start-time menu beside Send, not on the pill row, and summarizes a chosen start', async () => {
  serve({
    health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  renderNewTask()
  await pillReady()
  const menu = screen.getByRole('button', { name: 'Choose task start time' })
  expect(menu.closest('[data-slot="composer-footer-start"]')).toBeNull()
  expect(menu.closest('[data-slot="composer-send"]')?.contains(screen.getByRole('button', { name: 'Start task' }))).toBe(true)
  expect(document.querySelector('[data-slot="schedule-summary"]')).toBeNull()
  expect(screen.getByRole('button', { name: 'Start task' }).textContent).toBe('')
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  fireEvent.click(menu)
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  await waitFor(() => expect(document.querySelector('[data-slot="schedule-summary"]')?.textContent).toContain('After reset'), { timeout: 3000 })
})

it('gates scheduling while unchecked, checking, unavailable and changed, including keyboard submit', async () => {
  const delayed = deferredJson<unknown>()
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } }, deferredPreview: delayed.fetch })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
  await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('After usage limit resets'))
  const send = () => screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement
  expect(send().disabled).toBe(true)
  expect(textarea().disabled).toBe(false)
  const why = () => document.querySelector('[data-slot="schedule-blocked"]')?.textContent
  expect(why()).toBe('Finding when your usage limit resets…')
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/options'))).toBe(false)
  const previews = () => requests.filter(r => r.url.endsWith('/deferred-start/preview')).length
  await waitFor(() => expect(previews()).toBe(1), { timeout: 3000 })
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  expect(why()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(send().disabled).toBe(true)
  await act(async () => delayed.release({ available: false, reason: 'account-unverifiable', message: 'No reset available' }))
  await screen.findByRole('alert')
  expect(send().disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await act(async () => delayed.release({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r2' }))
  await waitFor(() => expect(send().disabled).toBe(false))
  fireEvent.change(textarea(), { target: { value: 'Later, reworded' } })
  expect(send().disabled).toBe(false)
  expect(why()).toBeUndefined()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  expect(previews()).toBe(3)
  fireEvent.change(textarea(), { target: { value: 'Later' } })
  expect(send().disabled).toBe(false)
  const toggle = document.querySelector('[data-slot="autonomous-toggle"]')!
  fireEvent.click(toggle)
  expect(send().disabled).toBe(true)
  fireEvent.click(toggle)
  expect(send().disabled).toBe(true)
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(textarea().value).toBe('Later')
  expect(requests.some(r => r.method === 'POST' && !r.url.endsWith('/preview') && !r.url.endsWith('/options'))).toBe(false)
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  expect((screen.getByRole('button', { name: 'Start task' }) as HTMLButtonElement).disabled).toBe(false)
})


describe('lost schedule response recovery', () => {
  it.each(['preview', 'settings', 'now', 'remount', 'retry-error', 'server-error', 'disabled-replay'])('replays only the frozen creation after changing %s', async (change) => {
    let revision = 'r1'
    serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
      deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: revision }), { status: 200 }),
    })
    const originalFetch = globalThis.fetch
    const accepted = new Map<string, unknown>()
    let loseResponse = true
    let disabledReplay = change === 'disabled-replay'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init)
      if (String(input).endsWith('/deferred-start')) {
        if (!loseResponse && disabledReplay) {
          disabledReplay = false
          return new Response(JSON.stringify({ error: 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0' }), { status: 409 })
        }
        const body = JSON.parse(String(init?.body))
        accepted.set(body.idempotencyKey, body)
        if (loseResponse) {
          loseResponse = false
          await new Promise(resolve => setTimeout(resolve, 20))
          if (change === 'server-error') return new Response(JSON.stringify({ error: 'Failed after persistence' }), { status: 409 })
          throw new Error('Accepted, but response lost')
        }
      }
      return response
    })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Original task' } })
    fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
    await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText('After usage limit resets'))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
    await screen.findByRole('button', { name: 'Recover original schedule' })
    await waitFor(() => expect(textarea().value).toBe('Original task'))
    revision = 'r2'
    if (change === 'remount') {
      cleanup()
      renderNewTask()
      await pillReady()
      await screen.findByRole('button', { name: 'Recover original schedule' })
      fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
      await waitFor(() => expect((screen.getByLabelText('After usage limit resets') as HTMLInputElement).disabled).toBe(false))
      fireEvent.click(screen.getByLabelText('After usage limit resets'))
    }
    if (change === 'settings') {
      fireEvent.change(textarea(), { target: { value: 'Changed task' } })
      fireEvent.click(document.querySelector('[data-slot="autonomous-toggle"]')!)
    }
    if (change === 'now') fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
    else {
      if (change !== 'settings' && change !== 'remount') fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(requests.filter(r => r.url.endsWith('/preview')).length).toBe(2), { timeout: 3000 })
    }
    expect((screen.getByRole('button', { name: change === 'now' ? 'Start task' : 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
    expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
    if (change === 'retry-error' || change === 'disabled-replay') {
      loseResponse = change === 'retry-error'
      fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
      await screen.findByRole('button', { name: 'Recover original schedule' })
      expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
    await waitFor(() => expect(location()).toBe('/'))
    const bodies = requests.filter(r => r.url.endsWith('/deferred-start')).map(r => r.body)
    expect(bodies).toHaveLength(change === 'retry-error' || change === 'disabled-replay' ? 3 : 2)
    for (const body of bodies) expect(body).toEqual(bodies[0])
    if (change === 'settings') expect(readDraft().text).toBe('Changed task')
    expect(accepted.size).toBe(1)
    expect(postedBody()).toBeUndefined()
  })
})

it.each([
  [400, 'Choose a future date and time in the server time zone.'],
  [409, 'Settings or reset time changed. Check the preview again.'],
  [409, 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0'],
])('preserves deferred intent after definite %s rejection: %s', async (status, error) => {
  serve({ health: { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } },
    deferredPreview: async () => new Response(JSON.stringify({ available: true, notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', previewRevision: 'r1' }), { status: 200 }),
  })
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    return String(input).endsWith('/deferred-start')
      ? new Response(JSON.stringify({ error }), { status })
      : response
  })
  renderNewTask()
  await pillReady()
  fireEvent.change(textarea(), { target: { value: 'Rejected task' } })
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
  fireEvent.click(screen.getByLabelText('Pick date & time'))
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2099-01-01' } })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Schedule task' }))
  await waitFor(() => expect(textarea().value).toBe('Rejected task'))
  expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByText(/Earliest start:/)).toBeNull()
  expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2099-01-01')
  expect(screen.queryByRole('button', { name: 'Recover original schedule' })).toBeNull()
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Schedule task' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByLabelText('Now', { selector: 'input' }))
  fireEvent.change(textarea(), { target: { value: 'Corrected task' } })
  await startTask()
  expect(postedBody()).toMatchObject({ task: 'Corrected task' })
})

it('restores a frozen schedule from tab storage before a bookmarklet can start another task', async () => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude', variants: 3 },
    start: { kind: 'usage-reset' },
    previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  renderNewTask('/new?skill=om-fix&ref=123&auto=1&key=k-real')
  await screen.findByRole('button', { name: 'Recover original schedule' })
  await pillReady('om-fix')
  expect(postedBody()).toBeUndefined()
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe('/'))
  expect(requests.find(r => r.url.endsWith('/deferred-start'))?.body).toEqual(frozen)
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(postedBody()).toBeUndefined()
})

it.each(['launched', 'cancelled'] as const)('recovers a terminal %s result without creating another task', async outcome => {
  const frozen = {
    task: { task: 'Original task', workflow: 'quick-task', runner: 'claude' },
    start: { kind: 'usage-reset' }, previewRevision: 'original-revision',
    idempotencyKey: 'b76aee2a-0067-4410-bfd1-67096e0e6a14',
  }
  sessionStorage.setItem('cez-pending-schedule:default', JSON.stringify(frozen))
  serve()
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init)
    if (String(input).endsWith('/deferred-start')) return new Response(JSON.stringify({ scheduled: {
      id: 'original', requestDigest: 'x', outcome, runIds: outcome === 'launched' ? ['started-run'] : [],
    } }), { status: 201 })
    return response
  })
  renderNewTask()
  await screen.findByRole('button', { name: 'Recover original schedule' })
  fireEvent.click(screen.getByRole('button', { name: 'Recover original schedule' }))
  await waitFor(() => expect(location()).toBe(outcome === 'launched' ? '/tasks/started-run' : '/'))
  expect(sessionStorage.getItem('cez-pending-schedule:default')).toBeNull()
  expect(requests.filter(r => r.url.endsWith('/deferred-start'))).toHaveLength(1)
  expect(postedBody()).toBeUndefined()
})
