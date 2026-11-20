import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Toaster, resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, renderView, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  it('keeps a waiting composer enabled when a retrying current step uses a usable provider', async () => {
    renderView(
      <ThreadView
        run={run('waiting', {
          runner: 'claude',
          currentStepId: 'retry',
          steps: [{ id: 'retry', name: 'Retry', kind: 'agent', status: 'waiting', iterations: 2, tokensUsed: 0, backend: 'codex' }],
        })}
        thread={reduceThread(EVENTS)}
      />,
      {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
        { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )

    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
  })

  it('monitoring → no paused hint, "message" placeholder, and a "monitoring" pill (#490)', () => {
    renderView(<ThreadView run={run('running', { activity: 'monitoring' })} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('monitoring')
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Message the agent — / for skills, @ for files…')
  })

  /** A closed run with a session to resume is still AUTHORABLE: Continue takes a prompt, so
   *  the composer stays live and its send is that Continue. */
  it('a failure whose advice is "continue to resume it" makes Continue a button that continues', async () => {
    const IDLE = 'the session closed after inactivity before the task declared completion — continue to resume it'
    renderView(
      <ThreadView
        run={run('failed', {
          error: IDLE,
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    const footer = document.querySelector('[data-slot="thread-footer"]') as HTMLElement
    expect(button.textContent).toBe('Continue')
    expect(footer.textContent).toContain(
      'Session failed — the session closed after inactivity before the task declared completion — Continue to resume it',
    )
    fireEvent.click(button)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/continue' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('with the provider disconnected the Continue is still there — greyed, saying why', async () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'the session closed after inactivity before the task declared completion — continue to resume it',
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
      {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'not-installed', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(true)
      expect(el!.title).not.toBe('Checking the agent provider…')
      return el!
    })
    expect(button.title.length).toBeGreaterThan(0)
  })

  it('any failure with a session to continue offers Continue after its message', async () => {
    const MISSING = 'continue failed: claude CLI exited with code 1 — No conversation found with session ID: s-1'
    renderView(
      <ThreadView
        run={run('failed', {
          error: MISSING,
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe(
      `Session failed — ${MISSING} · Continue`,
    )
    fireEvent.click(button)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/continue' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('telemetry 77117b95: a footer Continue on a record that has drifted live refetches instead of toasting', async () => {
    const sent: { path: string; method: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input)
        const method = init.method ?? 'GET'
        sent.push({ path, method })
        const json = (body: unknown, status = 200) =>
          Promise.resolve(
            new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
          )
        if (path === '/api/v1/providers/status')
          return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
        if (path === '/api/v1/runs/r1/continue' && method === 'POST') return json({ error: 'run is still active' }, 409)
        if (path === '/api/v1/runs/r1' && method === 'GET') return json(run('running'))
        return json([])
      }),
    )
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ThreadView
            run={run('failed', {
              error: 'the session closed after inactivity before the task declared completion — continue to resume it',
              steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' }],
            })}
            thread={reduceThread(EVENTS)}
          />
        </MemoryRouter>
        <Toaster />
      </QueryClientProvider>,
    )

    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="footer-continue"]') as HTMLButtonElement | null
      expect(el).not.toBeNull()
      expect(el!.disabled).toBe(false)
      return el!
    })
    fireEvent.click(button)

    await waitFor(() => expect(sent.some((r) => r.method === 'GET' && r.path === '/api/v1/runs/r1')).toBe(true))
    expect(sent.some((r) => r.path === '/api/v1/runs/r1/messages')).toBe(false)
    const toastEl = document.querySelector('[data-slot="toast"]')
    expect(toastEl?.textContent ?? '').not.toContain('run is still active')
  })

})
