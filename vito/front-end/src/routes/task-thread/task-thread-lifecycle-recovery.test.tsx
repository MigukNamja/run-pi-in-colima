import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { lifecycleQueryKeys } from '@/api/worktree-lifecycle'
import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

it('shows lifecycle recovery before agent activity and prevents misleading reply controls', async () => {
  const operationId = '11111111-1111-4111-8111-111111111111'
  const queryClient = createQueryClient()
  queryClient.setQueryData(lifecycleQueryKeys.operation(operationId), {operation:{id:operationId,worktreeId:operationId,generation:1,phase:'setup',intent:'create',state:'needs_attention',revision:1,createdAt:'now',updatedAt:'now',history:[],entries:[],allowedActions:['retry','start-anyway','cancel-task']}})
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('[]', {status:200,headers:{'content-type':'application/json'}}))))
  const fixture = run('waiting', {worktreeLifecycle:{worktreeId:operationId,generation:1,activeOperationId:operationId,phase:'setup',state:'needs_attention',needsAttention:true}})
  render(<QueryClientProvider client={queryClient}><MemoryRouter><ThreadView run={fixture} thread={reduceThread([])} /></MemoryRouter></QueryClientProvider>)
  expect((await screen.findAllByText('Setup needs attention')).length).toBeGreaterThan(0)
  expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
  expect(document.querySelector('[data-slot="working-indicator"]')).toBeNull()
  expect(screen.getByText('Resolve the worktree operation above before continuing this task.')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(document.querySelector('[data-slot="session-usage"]')).toBeNull()
})

describe('Manager source task arrivals', () => {
  const questions = [{ header: 'Publish', question: 'Publish this report?', options: [{ label: 'Publish report' }, { label: 'Hold report' }] }]

  function renderSourceTask(events: RunEvent[]) {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    saveThreadScroll('r1:main', { top: 640, atBottom: false })
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/p/alpha/tasks/r1/chat#ask']}>
          <main data-slot="main"><ThreadView run={run('waiting')} thread={reduceThread(events)} /></main>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  afterEach(() => {
    cleanup()
    clearThreadScrollCaches()
    vi.restoreAllMocks()
  })

  it.each([false, true])('opens a plain-text waiting request at latest (historical answered card: %s)', (answeredCard) => {
    const earlier = answeredCard ? [
      line(8, 'ask.requested', { requestId: 'old-ask', questions }),
      line(9, 'user-message', { text: 'Publish: Hold report' }),
      line(9.5, 'ask.closed', { requestId: 'old-ask', reason: 'answered', answer: 'Publish: Hold report' }),
    ] : []
    renderSourceTask([...EVENTS, ...earlier, line(10, 'text', { text: 'Please review the updated report before I publish it.' })])
    expect(screen.queryByRole('button', { name: 'Publish report' })).toBeNull()
    expect((document.querySelector('[data-slot="main"]') as HTMLElement).scrollTop).toBe(1500)
  })

  it('still reveals and focuses an unanswered structured question', () => {
    const reveal = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: reveal })
    try {
      renderSourceTask([...EVENTS, line(8, 'ask.requested', { requestId: 'open-ask', questions })])
      const choice = screen.getByRole('button', { name: 'Publish report' })
      expect(document.activeElement).toBe(choice)
      expect(reveal).toHaveBeenCalledWith({ block: 'center' })
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    }
  })
})
