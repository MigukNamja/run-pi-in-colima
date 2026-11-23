import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, vi } from 'vitest'
import type { ReactNode } from 'react'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus, StepState } from '@open-mercato/cezar-api-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { RunHeader, type RunTab } from './run-header'
import { __resetGitStepFlights } from '../task-git/run-git-step'
import type { TaskWorkspaceBridge } from '@/lib/task-workspace-bridge'
import { useLocation } from 'react-router'
import { resetTaskWorkspaceBridge } from '@/lib/task-workspace-bridge'

export function useRunHeaderLifecycle(): void {
  beforeEach(() => {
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
    __resetGitStepFlights()
    resetTaskWorkspaceBridge()
    act(() => resetToasts())
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
}

export const step = (extra: Partial<StepState> = {}): StepState => ({
  id: 'task',
  name: 'Do the task',
  kind: 'agent',
  status: 'done',
  iterations: 1,
  tokensUsed: 0,
  ...extra,
})

export const run = (status: RunStatus, extra: Partial<ApiRun> = {}): ApiRun => ({
  id: 'r1',
  title: 'do the thing plz',
  titleSummary: 'Do the thing',
  workflow: 'quick-task',
  task: 'Summarize what this project does.',
  status,
  createdAt: '2026-07-14T12:00:00.000Z',
  tokensUsed: 27_000,
  inputTokens: 24_600,
  outputTokens: 2_400,
  archived: false,
  steps: [step({ sessionId: 'sess-1' })],
  ...extra,
})

export interface SentRequest {
  path: string
  method: string
  body: unknown
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Stubs fetch, records every request, and lets a test override specific paths. Defaults:
 *  the runs list is empty, every mutation succeeds with `{}`. */
export function stubFetch(overrides: Record<string, () => Response> = {}): SentRequest[] {
  const sent: SentRequest[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      sent.push({
        path,
        method,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      })
      const override = overrides[path]
      if (override) return override()
      if (method === 'GET' && path === '/api/v1/runs') return jsonResponse([])
      if (method === 'GET' && path === '/api/v1/providers/status') {
        return jsonResponse({
          providers: [
            { provider: 'claude', status: 'connected', enabled: true },
            { provider: 'codex', status: 'not-installed', enabled: true },
            { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
          ],
        })
      }
      return jsonResponse({})
    }),
  )
  return sent
}

/** The router's current hash, so a test can see where a header action sent the user. */
export function HashProbe() {
  return <div data-slot="hash-probe">{useLocation().hash}</div>
}

export function renderHeader(
  record: ApiRun,
  onMarkedUnread?: () => void,
  planTally?: { done: number; total: number },
  tab?: RunTab,
) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/tasks/${record.id}`]}>
        <Routes>
          <Route
            path="/tasks/:id"
            element={
              <RunHeader
                run={record}
                onMarkedUnread={onMarkedUnread}
                planTally={planTally}
                tab={tab}
              />
            }
          />
          {}
          <Route path="/tasks" element={<div data-slot="home-probe" />} />
        </Routes>
        <HashProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

export const gitButtonText = () => document.querySelector('[data-slot="git-button"] button')?.textContent

/** The title row's right side: the primary action, its companion and Open in…. */
export const primaryRow = () => within(document.querySelector('[data-slot="run-primary-actions"]') as HTMLElement)

/** The primary button's label — a state action, or the git step the policy chose. */
export const primaryLabel = () =>
  document.querySelector('[data-slot="run-primary"]')?.textContent?.trim() ??
  document.querySelector('[data-slot="run-primary-actions"] [data-slot="git-button"] [data-variant="primary"]')?.textContent?.trim() ??
  null

export const secondaryLabel = () =>
  document.querySelector('[data-slot="run-secondary"]')?.textContent?.trim() ??
  document.querySelector('[data-slot="run-primary-actions"] [data-slot="git-button"] [data-variant="outline"]')?.textContent?.trim() ??
  null

/** The header as the Changes tab renders it — "Review changes" steps aside there. */
export const renderGitTab = (record: ApiRun) => renderHeader(record, undefined, undefined, 'changes')

/** The ⋯ menu — the palette's actions — opened. */
export async function openMenu(): Promise<ReturnType<typeof within>> {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }))
  return within(await screen.findByRole('menu'))
}

export const menuLabels = (menu: ReturnType<typeof within>) =>
  menu.getAllByRole('menuitem').map((item: HTMLElement) => item.querySelector('[data-slot="menu-label"]')?.textContent)

/** A menu row's visible second line — a disabled row's reason, or a command's own detail. */
export const detailOf = (item: HTMLElement) => item.querySelector('[data-slot="dropdown-menu-item-detail"]')?.textContent ?? null

export const closeMenu = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

export const bridge = (overrides: Partial<TaskWorkspaceBridge> = {}): TaskWorkspaceBridge => ({
  runId: 'r1',
  views: ['session', 'changes', 'commits', 'files'],
  activeView: 'session',
  openView: vi.fn(),
  openViewBeside: vi.fn(),
  layouts: [],
  selectLayout: vi.fn(),
  maximized: false,
  toggleMaximized: vi.fn(),
  splitView: null,
  terminal: { allowed: false, open: false, inColumn: false, toggle: vi.fn(), openInColumn: vi.fn() },
  focusComposer: vi.fn(),
  focusQuestion: null,
  openFile: vi.fn(),
  markedUnread: vi.fn(),
  ...overrides,
})

/** Open the PR `+N` and return the chips it lists — every PR, the visible one included. */
export async function overflowChips(): Promise<Element[]> {
  fireEvent.click(document.querySelector('[data-slot="run-meta"] [data-slot="reference-overflow"]')!)
  const list = await screen.findByText('References')
  return [...(list.parentElement as HTMLElement).querySelectorAll('[data-slot="pr-chip"]')]
}

export async function clickTerminalResume(): Promise<void> {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Open in…' }))
  const menu = await screen.findByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Terminal \(resume session\)/ }))
}
