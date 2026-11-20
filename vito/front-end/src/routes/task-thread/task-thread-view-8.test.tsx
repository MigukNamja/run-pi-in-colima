import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { queryKeys } from '@/api/queries'
import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { run, withDrafts } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  describe('in-task drafts', () => {
    it('leaves the composer empty when this task has no draft — including another surface\'s', async () => {
      const queryClient = withDrafts({ 'review-notes': { text: 'notes, not a reply' } })

      const composer = (await screen.findByLabelText('Reply to the agent')) as HTMLTextAreaElement
      await waitFor(() =>
        expect(queryClient.getQueryData(queryKeys.runs.drafts('r1'))).toBeDefined(),
      )
      expect(composer.value).toBe('')
    })

    it('re-opens a queued message\'s editor holding its unsaved edit, and only that one', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const path = String(input)
          const body =
            path === '/api/v1/runs/r1/drafts'
              ? {
                  surfaces: {
                    'message:m1': {
                      text: 'the edit I never saved',
                      images: [],
                      updatedAt: '2026-08-30T00:00:00.000Z',
                    },
                  },
                }
              : []
          return Promise.resolve(
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView
              run={run('queued', {
                queuedMessages: [
                  { id: 'm1', text: 'first', createdAt: '2026-07-21T10:00:00.000Z' },
                  { id: 'm2', text: 'second', createdAt: '2026-07-21T10:01:00.000Z' },
                ],
              })}
              thread={reduceThread([])}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )

      const editors = await screen.findAllByLabelText('Edit the message')
      expect(editors).toHaveLength(1)
      expect((editors[0] as HTMLTextAreaElement).value).toBe('the edit I never saved')
      expect(screen.getByText('second')).toBeTruthy()
    })

    it('does not carry a restored prompt draft into the next task', async () => {
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        const body =
          path === '/api/v1/runs/r1/drafts'
            ? {
                surfaces: {
                  'task-prompt': {
                    text: 'DRAFT OF TASK ONE',
                    images: [],
                    updatedAt: '2026-08-30T00:00:00.000Z',
                  },
                },
              }
            : path === '/api/v1/runs/r2/drafts'
              ? { surfaces: {} }
              : path === '/api/v1/providers/status'
                ? { providers: [{ provider: 'claude', status: 'connected', enabled: true }] }
                : []
        void init
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
      })
      vi.stubGlobal('fetch', fetchMock)

      const view = (id: string) => (
        <ThreadView run={run('queued', { id })} thread={reduceThread([])} />
      )
      const queryClient = createQueryClient()
      const { rerender } = render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{view('r1')}</MemoryRouter>
        </QueryClientProvider>,
      )

      const opened = await screen.findAllByLabelText('Edit the message')
      expect((opened[0] as HTMLTextAreaElement).value).toBe('DRAFT OF TASK ONE')

      rerender(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{view('r2')}</MemoryRouter>
        </QueryClientProvider>,
      )

      await waitFor(() =>
        expect(queryClient.getQueryData(queryKeys.runs.drafts('r2'))).toBeDefined(),
      )
      expect(screen.queryAllByLabelText('Edit the message')).toHaveLength(0)
      expect(
        fetchMock.mock.calls.filter(
          ([input, init]) =>
            String(input).startsWith('/api/v1/runs/r2/drafts/') &&
            (init as RequestInit | undefined)?.method === 'PUT',
        ),
      ).toHaveLength(0)
    })
  })
})
