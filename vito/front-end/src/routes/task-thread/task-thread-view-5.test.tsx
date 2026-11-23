import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'
import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, renderView, run, transcriptRows } from './task-thread-test-helpers'

describe('ThreadView', () => {
  /**
   * Review fix: the affordance callbacks are memoized on the mutations' `mutateAsync`
   * functions, not on the mutation RESULT objects — TanStack returns a fresh result object
   * every render, which would rebuild every thread row each time and defeat the memo that
   * exists because these threads get big enough to virtualize.
   *
   * Asserted as the observable consequence: re-rendering with identical inputs neither
   * duplicates nor loses the affordances, and the row builder is pure.
   */
  it('re-renders a queued run without duplicating or losing the affordances', () => {
    const fixture = run('queued', {
      queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
    })
    const thread = reduceThread(EVENTS)

    expect(transcriptRows(fixture, thread).map((r) => r.key)).toEqual(
      transcriptRows(fixture, thread).map((r) => r.key),
    )

    const { rerender } = renderView(<ThreadView run={fixture} thread={thread} />)
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ThreadView run={fixture} thread={thread} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
    expect(screen.getAllByLabelText('Edit message')).toHaveLength(1)
  })
})
