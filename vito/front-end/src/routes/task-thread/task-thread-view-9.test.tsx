import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, renderView, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  /** #472 — the edit/remove affordances exist only while the run is queued. */
  it('offers edit + remove on stacked bubbles and edit-only on the prompt, while queued', () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    expect(screen.getByLabelText('Edit the prompt')).toBeTruthy()
    expect(screen.getAllByLabelText('Edit message')).toHaveLength(1)
    expect(screen.getAllByLabelText('Remove message')).toHaveLength(1)
  })

  it('renders the bubbles read-only once the run is running', () => {
    renderView(
      <ThreadView
        run={run('running', {
          queuedMessages: [{ id: 'm1', text: 'stacked', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    expect(screen.queryByLabelText('Edit the prompt')).toBeNull()
    expect(screen.queryByLabelText('Edit message')).toBeNull()
    expect(screen.queryByLabelText('Remove message')).toBeNull()
  })

  it('PATCHes the edited text, and Escape cancels without writing', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = []

    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'typo here', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )

    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'discarded' } })
    fireEvent.keyDown(screen.getByLabelText('Edit the message'), { key: 'Escape' })
    expect(screen.queryByLabelText('Edit the message')).toBeNull()
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)

    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'fixed now' } })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url).toContain('/queued-messages/m1')
    expect(patch.body).toMatchObject({ text: 'fixed now' })
  })

  it('keeps a failed edit open and surfaces the server error', async () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'typo here', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(
        new Response(JSON.stringify({ error: 'run already started' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
      )),
    )

    fireEvent.click(screen.getAllByLabelText('Edit message')[0]!)
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'fixed now' } })
    fireEvent.click(screen.getByText('Save'))

    expect((await screen.findByRole('alert')).textContent).toContain('run already started')
    expect((screen.getByLabelText('Edit the message') as HTMLTextAreaElement).value).toBe('fixed now')
  })

  it('DELETEs a removed message', async () => {
    const calls: string[] = []

    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [{ id: 'm1', text: 'remove me', createdAt: '2026-07-21T10:00:00.000Z' }],
        })}
        thread={reduceThread([])}
      />,
    )
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'DELETE') calls.push(String(input))
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    fireEvent.click(screen.getAllByLabelText('Remove message')[0]!)
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toContain('/queued-messages/m1')
  })

  it('PATCHes the run itself when the initial prompt is edited', async () => {
    const bodies: unknown[] = []

    renderView(<ThreadView run={run('queued')} thread={reduceThread([])} />)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? 'GET') === 'PATCH' && !String(input).includes('queued-messages')) {
          bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined)
        }
        const body = (init?.method ?? 'GET') === 'GET' ? '[]' : '{}'
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
      }),
    )
    fireEvent.click(screen.getByLabelText('Edit the prompt'))
    fireEvent.change(screen.getByLabelText('Edit the message'), { target: { value: 'a better prompt' } })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ task: 'a better prompt' })
  })

  /** #472 — a queued run has not started, so its prompt is still authorable. */
  it('queued → the composer is ENABLED with its own placeholder and hint, and no Continue', () => {
    renderView(<ThreadView run={run('queued')} thread={reduceThread(EVENTS)} />)
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Add to the prompt — sent when the run starts…')
    expect(document.querySelector('[data-slot="queued-hint"]')?.textContent).toContain(
      'folded into the prompt before the run starts',
    )
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
  })

  /**
   * The scope boundary: the queued branch is `queued` ONLY, and the composer only stays live
   * on a closed run that HAS a session to resume. This `done` run has none, so it is the one
   * remaining genuinely-disabled state — and it is told so honestly, without offering a
   * Continue it cannot perform.
   */
  it('closed with no resumable session → disabled composer, and no Continue invented', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    expect(textarea.placeholder).toBe('Session closed — no session to resume.')
    expect(document.querySelector('[data-slot="follow-up-engine"]')).toBeNull()
    expect(document.querySelector('[data-slot="queued-hint"]')).toBeNull()
  })

  it('done → the closed footer; failed → the danger footer carrying the run error', () => {
    renderView(<ThreadView run={run('done')} thread={reduceThread(EVENTS)} />)
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe('Session closed')
    cleanup()

    renderView(<ThreadView run={run('failed', { error: 'checks failed' })} thread={reduceThread(EVENTS)} />)
    const footer = document.querySelector('[data-slot="thread-footer"]')
    expect(footer?.textContent).toBe('Session failed — checks failed')
    expect(footer?.className).toContain('text-danger')
  })

})
