import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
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
import { HEALTH, PROVIDERS_CONNECTED, SKILLS, WORKFLOWS, REPO, MODELS, CONFIG, WORKSPACE_CONFIG } from './new-task-test-fixtures'
import type { AgentProfilesResponse } from '@open-mercato/cezar-api-client'
import { within } from '@testing-library/react'

export function installNewTaskHooks() {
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
}

export type Recorded = { method: string; url: string; body?: unknown }

let requests: Recorded[]

export function deferredJson<T>() {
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

export function serve(overrides: {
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
  /** Agent accounts (spec 2026-07-29-agent-profiles). Omitted answers a 404, which is how every
   *  pre-existing test here keeps a composer with no account pill at all. */
  agentProfiles?: AgentProfilesResponse
  /** What `GET …/agent-profiles/:id/status` probes, per account id — read per request. */
  accountStatus?: Record<string, 'connected' | 'disconnected'>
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
      if (url === '/api/v1/models?runner=codex') {
        return json({
          runner: 'codex',
          models: [{
            id: 'gpt-future',
            label: 'gpt-future',
            description: 'Newest',
            reasoningEfforts: [
              { id: 'low', description: 'Faster' },
              { id: 'high', description: 'More thorough' },
            ],
          }],
          source: 'live',
          stale: false,
        })
      }
      if (url === '/api/v1/models?runner=claude') return json({ runner: 'claude', models: [{ id: 'opus', label: 'opus', description: 'Opus 5', reasoningEfforts: [{ id: 'high', description: '' }, { id: 'max', description: '' }] }, { id: 'sonnet', label: 'sonnet', description: 'Sonnet 5' }], source: 'live', stale: false })
      if (url === '/api/v1/models?runner=cursor') return json({ runner: 'cursor', models: [{ id: 'composer-2.5', label: 'Composer 2.5', description: '' }], source: 'live', stale: false })
      if (url === '/api/v1/skills') {
        if (data.skillsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.skills, data.skillsStatus)
      }
      if (url === '/api/v1/workflows' && method === 'GET') {
        if (data.workflowsStatus === 'pending') return new Promise<never>(() => {})
        return json(data.workflows, data.workflowsStatus)
      }
      if (url === '/api/v1/repo') return json(data.repo)
      if (url === '/api/v1/launch-key') return json({ key: data.launchKey })
      if (url === '/api/v1/ui-state' && method === 'GET') return json(data.uiState, data.uiStateStatus)
      if (url === '/api/v1/ui-state' && method === 'PUT') return json(body ?? {})
      if (url === '/api/v1/runs' && method === 'POST') return json(data.createRun, data.createRunStatus)
      if (url === '/api/v1/config' && method === 'GET')
        return typeof data.config === 'function'
          ? data.config()
          : json({ ...CONFIG, ...data.config })
      if (url === '/api/v1/config' && method === 'PUT')
        return json({ baseBranch: (body as { baseBranch: string | null }).baseBranch, defaultRunner: 'claude' })
      if (url === '/api/v1/workspace/config' && method === 'GET') return json(data.workspaceConfig)
      if (url === '/api/v1/workspace/agent-profiles' && method === 'GET' && data.agentProfiles) {
        return json(data.agentProfiles)
      }
      const accountStatus = url.match(/^\/api\/v1\/workspace\/agent-profiles\/([^/?]+)\/status/)
      if (accountStatus && data.accountStatus?.[accountStatus[1]!]) {
        return json({ status: { provider: 'claude', status: data.accountStatus[accountStatus[1]!], profileId: accountStatus[1] } })
      }
      return json({ error: `unmocked ${method} ${url}` }, 404)
    }),
  )
}

export function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search}</output>
}

export function renderNewTask(entry = '/new') {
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

export const textarea = () => screen.getByLabelText('Describe a task for the agent') as HTMLTextAreaElement

export const pngFile = (name = 'shot.png', bytes: number[] = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/png' })

export const paste = (target: HTMLTextAreaElement, files: File[]) =>
  fireEvent.paste(target, {
    clipboardData: {
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    },
  })

export const attachmentChips = () => screen.queryAllByLabelText(/^Remove /)

export const sourcePill = () => screen.getByRole('button', { name: 'Choose a skill or workflow' })

export const location = () => screen.getByTestId('location').textContent

/** Seed the composer draft with a picked source — the ONLY thing that preselects one now.
 *  The persisted `lastTask` deliberately no longer does (see `resolveSource`), which is what
 *  keeps a skill from following the user into every task after the one they picked it for. */
export const draftSource = (source: { source: 'skill' | 'workflow'; ref: string }) =>
  writeDraft({ ...readDraft(), source })

/** The pickers resolve once workflows+skills+ui-state answered — wait for the real label.
 *  The default is the EMPTY source pill: `/new` opens with no skill and no workflow picked. */
export async function pillReady(label = 'Skill') {
  await waitFor(() => {
    expect(sourcePill().textContent).toContain(label)
    expect(textarea().disabled).toBe(false)
  })
}

export const startTask = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(true))
}

export const postedBody = () => requests.find((r) => r.method === 'POST' && r.url === '/api/v1/runs')?.body

export const optionsPanel = () => document.querySelector('[data-slot="composer-options"]') as HTMLElement | null

export async function openOptions(): Promise<HTMLElement> {
  if (!optionsPanel()) {
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await waitFor(() => expect(optionsPanel()).not.toBeNull())
  }
  return optionsPanel()!
}

/** Pick a row of a menu pill by its label. */
export async function pickPill(slot: string, label: string) {
  fireEvent.pointerDown(document.querySelector(`[data-slot="${slot}"]`) as HTMLElement)
  const options = await screen.findAllByRole('menuitemradio')
  fireEvent.click(options.find((o) => o.textContent?.includes(label)) as HTMLElement)
  await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))
}

/** The panel's own copy of a row picker — the row's copy sits OUTSIDE the popover, so a pointer
 *  on it dismisses the panel (as any outside click should). */
export const inPanel = (name: string) => within(optionsPanel()!).getByRole('button', { name })

export const isolationPill = () => document.querySelector('[data-slot="isolation-pill"]') as HTMLButtonElement | null

export const modePill = () => document.querySelector('[data-slot="mode-pill"]') as HTMLButtonElement | null

/** The "Start" row: the schedule menu lives inside Options now. */
export async function openScheduleMenu() {
  await openOptions()
  fireEvent.click(screen.getByRole('button', { name: 'Choose task start time' }))
}

/** The dispatch settings' Selects (the repo's, not native): read the offered labels, pick one. */
export async function selectOptions(label: string): Promise<string[]> {
  fireEvent.click(screen.getByLabelText(label))
  const options = await screen.findAllByRole('option')
  const labels = options.map((o) => o.textContent ?? '')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  return labels
}

export async function pickSelect(label: string, option: string) {
  fireEvent.click(screen.getByLabelText(label))
  fireEvent.click(await screen.findByRole('option', { name: option }))
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
}
