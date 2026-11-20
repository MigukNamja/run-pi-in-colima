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
  expect(await screen.findByText('Setup needs attention')).toBeTruthy()
  expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
  expect(document.querySelector('[data-slot="working-indicator"]')).toBeNull()
  expect(screen.getByText('Resolve the worktree operation above before continuing this task.')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
})
