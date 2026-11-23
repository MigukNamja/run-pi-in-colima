import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'
import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, renderView, run } from './task-thread-test-helpers'

describe('ThreadView', () => {
  it.each([
    [{}, 'showing the complete session'],
    [{ isFetchingOlder: true }, 'loading earlier items'],
    [{ isFetchingOlder: true, olderError: 'Could not load earlier items' }, 'earlier items could not be loaded'],
  ])('claims a complete fallback session only once nothing is left to refill (#882): %j', (state, copy) => {
    const history = {
      fallback: true,
      hasOlder: false,
      isFetchingOlder: false,
      retainedPages: 0,
      ...state,
    } as unknown as RunHistoryState
    renderView(<ThreadView run={run('done')} thread={reduceThread([])} history={history} />)

    expect(document.querySelector('[data-slot="history-fallback"]')?.textContent).toContain(copy)
  })

  it('failed by a usage limit → the dock says when it resumes itself, and links the setting', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'step "work" failed: Claude AI usage limit reached|1754236800',
          autoResumeAt: '2026-08-03T17:00:30.000Z',
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="auto-resume-hint"]')
    expect(hint?.textContent).toContain('Usage limit reached — this task resumes automatically at')
    expect(hint?.querySelector('time')?.textContent).toMatch(/:\d{2}:30\b/)
    expect(hint?.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-03T17:00:30.000Z')
    expect(screen.getByRole('link', { name: 'Auto-resume settings' }).getAttribute('href')).toBe(
      '/settings/global/behaviour#auto-resume',
    )
  })

  it('offers a per-task opt-out that hits DELETE /auto-resume for THIS run only', async () => {
    const calls: Array<{ url: string; method: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET' })
        const body = String(input).endsWith('/auto-resume') ? { cancelled: true } : []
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
            run={run('failed', { autoResumeAt: '2026-08-03T17:00:30.000Z' })}
            thread={reduceThread(EVENTS)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Don’t resume' }))
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/runs/r1/auto-resume'))).toBe(true),
    )
  })

  it('an ordinary failure has no resume hint — the promise is only made when the server armed one', () => {
    renderView(<ThreadView run={run('failed', { error: 'boom' })} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="auto-resume-hint"]')).toBeNull()
  })

  it('running → the composer stays enabled with the "message" placeholder, no paused hint', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Message the agent — / for skills, @ for files…')
  })

  it('running → the chat box still names its engine, read-only — a live session cannot switch', () => {
    renderView(<ThreadView run={run('running', { runner: 'claude', model: 'opus' })} thread={reduceThread(EVENTS)} />)
    const engine = document.querySelector('[data-slot="run-engine"]') as HTMLElement
    expect(engine).not.toBeNull()
    expect(engine.querySelector('[data-slot="run-engine-runner"]')?.textContent).toBe('claude')
    expect(engine.querySelector('button')).toBeNull()
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
  })

  it('a continuable run swaps the read-only engine for the editable pills', async () => {
    renderView(
      <ThreadView
        run={run('done', {
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    await waitFor(() => expect(document.querySelector('[data-slot="follow-up-engine"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="run-engine"]')).toBeNull()
  })

  it('running → an empty box shows only ■ Stop; typing adds Send beside it', () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    const stop = screen.getByRole('button', { name: 'Stop the run' })
    expect(stop.getAttribute('data-slot')).toBe('composer-stop')
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Reply to the agent'), { target: { value: 'also check the tests' } })
    const send = screen.getByRole('button', { name: 'Send' })
    const stillStop = screen.getByRole('button', { name: 'Stop the run' })
    expect(stillStop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect((send as HTMLButtonElement).disabled).toBe(false)
  })

  it('the Stop button names itself in a tooltip, on hover and on keyboard focus', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    fireEvent.focus(screen.getByRole('button', { name: 'Stop the run' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe('Stop the run')
  })

  it('waiting → End session sits beside the "waiting for your reply" hint and finishes the run', async () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const hint = document.querySelector('[data-slot="paused-hint"]') as HTMLElement
    const end = within(hint).getByRole('button', { name: 'End session' })
    fireEvent.click(end)
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(
          ([input, init]) => String(input) === '/api/v1/runs/r1/finish' && init?.method === 'POST',
        ),
      ).toBe(true),
    )
  })

  it('waiting → no Stop: the agent is waiting on you, so the button stays a reply', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    expect(screen.queryByRole('button', { name: 'Stop the run' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeNull()
  })

  it('running → ■ Stop confirms before it cancels', async () => {
    renderView(<ThreadView run={run('running')} thread={reduceThread(EVENTS)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }))
    const cancelled = () =>
      vi.mocked(fetch).mock.calls.some(
        ([input, init]) => String(input) === '/api/v1/runs/r1/cancel' && init?.method === 'POST',
      )
    expect(cancelled()).toBe(false)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop the run' }))
    await waitFor(() => expect(cancelled()).toBe(true))
  })

  it('a finished run has no Stop — there is nothing live to stop', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    expect(screen.queryByRole('button', { name: 'Stop the run' })).toBeNull()
  })

  it.each([
    ['disabled', { provider: 'claude', status: 'connected', enabled: false }],
    ['disconnected', { provider: 'claude', status: 'disconnected', enabled: true }],
  ] as const)('keeps a queued Codex prompt authorable when fallback Claude is %s', async (_case, claude) => {
    renderView(
      <ThreadView run={run('queued', { runner: undefined })} thread={reduceThread([])} />,
      {
        providers: [
          claude,
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
        ],
      },
    )

    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(textarea.placeholder).toBe('Add to the prompt — sent when the run starts…')
    expect(screen.queryByRole('link', { name: 'Configure providers' })).toBeNull()
  })
})
