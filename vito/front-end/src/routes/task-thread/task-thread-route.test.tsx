import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'

import { TaskThreadRoute } from './task-thread'
import { historyBodyFor, renderRoute, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('TaskThreadRoute', () => {
  it('is honestly loading while /api/v1/runs/:id has not answered', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
    renderRoute('r1')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Loading task…')
    expect(document.querySelector('[data-route="task-thread"]')).not.toBeNull()
  })

  it('renders the auto-resume hint from what GET /runs/:id actually answers', async () => {
    const record = {
      id: 'r1',
      title: 'mock:limit ship it',
      workflow: 'quick-task',
      task: 'mock:limit ship it',
      status: 'failed',
      error: 'step "task" failed: Claude AI usage limit reached|1785785603',
      autoResumeAt: '2026-08-03T19:33:53.000Z',
      createdAt: '2026-08-03T19:23:00.000Z',
      finishedAt: '2026-08-03T19:23:13.000Z',
      tokensUsed: 0,
      archived: false,
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's1' }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input)
        const history = historyBodyFor(path, 'r1')
        const body =
          history !== undefined ? history : path === '/api/v1/runs/r1' ? record : path === '/api/v1/health' ? {} : []
        return Promise.resolve(
          new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    renderRoute('r1')
    const hint = await waitFor(() => {
      const found = document.querySelector('[data-slot="auto-resume-hint"]')
      expect(found).not.toBeNull()
      return found
    })
    expect(hint?.textContent).toContain('Usage limit reached — this task resumes automatically at')
  })

  it('unknown run id → the 404-style CenteredState with a way home', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })),
      ),
    )
    renderRoute('nope')
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Task not found')
    })
    expect(screen.getByRole('link', { name: 'Back to tasks' }).getAttribute('href')).toBe('/tasks')
    expect(document.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
  })
})
