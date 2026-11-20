import { QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ApiRun, HealthResponse, ProviderStatusResponse, RunEvent, RunStatus } from '@open-mercato/cezar-api-client'

import { TaskThreadRoute, ThreadView } from './task-thread'
import { buildTranscriptRows, mainTranscriptSections } from './session-transcript'
import { reduceThread } from './thread-state'

/** ThreadView now hosts the run header, whose hooks need a query client (mutations, the runs
 *  list) and a router (tabs, delete-navigates-home). Data assertions still drive the reduced
 *  fixture states directly — the providers are plumbing, not fixtures.
 *
 *  `health` is served on `/api/v1/health`: the footer's issue link is synthesized against the
 *  project's own repo remote (#526), so a test that wants one must say which repo this is. */
export function renderView(
  ui: ReactElement,
  providerStatus: ProviderStatusResponse = {
    providers: [
      { provider: 'claude', status: 'connected', enabled: true },
      { provider: 'codex', status: 'not-installed', enabled: true },
      { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
    ],
  },
  health: Partial<HealthResponse> = {},
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input)
      const body =
        path === '/api/v1/providers/status' ? providerStatus
        : path === '/api/v1/health' ? health
        : []
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }),
  )
  const queryClient = createQueryClient()
  return {
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>,
    ),
    queryClient,
  }
}

export const run = (status: RunStatus, extra: Partial<ApiRun> = {}): ApiRun =>
  ({
    id: 'r1',
    title: 'do the thing plz',
    titleSummary: 'Do the thing',
    workflow: 'quick-task',
    task: 'Summarize what this project does.',
    status,
    createdAt: '2026-07-14T12:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...extra,
  }) as ApiRun

export const line = (seq: number, type: string, rest: Record<string, unknown> = {}): RunEvent =>
  ({ seq, ts: '2026-07-14T12:00:00.000Z', type, ...rest }) as RunEvent

/** A small real-shaped transcript: dim lines, a v2 message, a tool, a v1 user reply. */
export const EVENTS: RunEvent[] = [
  line(1, 'lifecycle', { message: 'run started — workflow "quick-task" (runner: claude)' }),
  line(2, 'note', { message: 'worktree ready — branch cez/r1 (base main)' }),
  line(3, 'turn.started', { turnId: 'turn_1' }),
  line(4, 'item.completed', {
    item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'It is a **cockpit** for agents.' },
  }),
  line(5, 'item.completed', {
    item: { kind: 'tool', id: 'toolu_1', name: 'Bash', toolKind: 'execute', title: 'Ran npm test', status: 'completed', output: 'ok' },
  }),
  line(6, 'item.completed', { item: { kind: 'reasoning', id: 'item_2', text: 'Considering the layout…' } }),
  line(7, 'user-message', { text: 'Thanks!', imageCount: 2 }),
]

export const transcriptRows = (fixture: ApiRun, thread = reduceThread(EVENTS)) =>
  buildTranscriptRows(mainTranscriptSections(fixture, thread), fixture.id)


/** The bounded-history routes the thread route hydrates from (progressive-history spec): the
 *  newest page and the compact current-state context. The route-level suites below are about the
 *  RECORD — the auto-resume hint, the read receipt — not the transcript, so they answer both with
 *  an honest empty session. A catch-all `{}` would not do: these are typed payloads the hook
 *  reads directly, so an unmodelled route makes the whole thread fail for a reason that has
 *  nothing to do with what the test is proving. */
export const EMPTY_HISTORY_PAGE = {
  events: [],
  itemCount: 0,
  liveCursor: 'live-0',
  asOfSeq: 0,
  hasOlder: false,
}
export const EMPTY_HISTORY_CONTEXT = { contextEvents: [], asOfSeq: 0 }

/** The history payload for `path`, or `undefined` when it is not a history route — so each fetch
 *  stub below keeps its own routing table and only defers the two shared shapes to here. */
export function historyBodyFor(path: string, id: string): unknown {
  if (path === `/api/v1/runs/${id}/history`) return EMPTY_HISTORY_PAGE
  if (path === `/api/v1/runs/${id}/history-context`) return EMPTY_HISTORY_CONTEXT
  return undefined
}

/** Route-level: loading and 404 — driven through the real fetch boundary. jsdom has no
 *  EventSource, which `useRunEvents` treats as "no stream" — honest for these states. */
export function renderRoute(id: string) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/tasks/${id}`]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskThreadRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

export const withDrafts = (surfaces: Record<string, { text: string }>) => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input)
      const body =
        path === '/api/v1/runs/r1/drafts'
          ? {
              surfaces: Object.fromEntries(
                Object.entries(surfaces).map(([surface, entry]) => [
                  surface,
                  { ...entry, images: [], updatedAt: '2026-08-30T00:00:00.000Z' },
                ]),
              ),
            }
          : path === '/api/v1/providers/status'
            ? { providers: [{ provider: 'claude', status: 'connected', enabled: true }] }
            : []
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }),
  )
  const queryClient = createQueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return queryClient
}
