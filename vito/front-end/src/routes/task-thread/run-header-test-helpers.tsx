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
import { useLocation } from 'react-router'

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
function HashProbe() {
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
export const actionBar = () => within(document.querySelector('[data-slot="run-actions"]') as HTMLElement)
/** The title row's task-management icons (Pin · Archive · Delete · ⋯). */
export const itemActions = () => within(document.querySelector('[data-slot="task-item-actions"]') as HTMLElement)
export const buttonNames = (scope: ReturnType<typeof within>) =>
  scope.queryAllByRole('button').map((el: HTMLElement) => el.getAttribute('aria-label') ?? el.textContent?.trim())
/** The header as a tab with no composer renders it — Continue and Stop live in the header there. */
export const renderGitTab = (record: ApiRun) => renderHeader(record, undefined, undefined, undefined, 'changes')
/** An icon-only button's tooltip text — shown on keyboard focus as well as hover. */
export async function tooltipOf(trigger: HTMLElement): Promise<string | null> {
  fireEvent.focus(trigger)
  return (await screen.findByRole('tooltip')).textContent
}
export function cleanupTooltip(trigger: HTMLElement): void {
  fireEvent.blur(trigger)
}
/** Open the PR `+N` and return the chips it lists — every PR, the visible one included. */
export async function overflowChips(): Promise<Element[]> {
  fireEvent.click(document.querySelector('[data-slot="run-meta"] [data-slot="reference-overflow"]')!)
  const list = await screen.findByText('References')
  return [...(list.parentElement as HTMLElement).querySelectorAll('[data-slot="pr-chip"]')]
}
export async function openMore(): Promise<ReturnType<typeof within>> {
  fireEvent.pointerDown(itemActions().getByRole('button', { name: 'More actions' }))
  return within(await screen.findByRole('menu'))
}

export async function clickTerminalResume(): Promise<void> {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Open in…' }))
  const menu = await screen.findByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Terminal \(resume session\)/ }))
}
