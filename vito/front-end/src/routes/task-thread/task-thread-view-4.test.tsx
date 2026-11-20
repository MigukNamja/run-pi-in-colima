import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'
import type { ApiRun, RunEvent } from '@open-mercato/cezar-api-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, renderView, run, transcriptRows } from './task-thread-test-helpers'
import quotaFailure from './__fixtures__/codex-usage-limit.json'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  it('renders the recorded Codex quota error once across the transcript and footer', () => {
    const message = quotaFailure[0]!.message!
    const { container } = renderView(
      <ThreadView
        run={run('failed', {
          error: `continue failed: ${message}`,
          autoResumeAt: '2026-10-16T14:39:30.000Z',
        })}
        thread={reduceThread(quotaFailure as RunEvent[])}
      />,
    )
    expect(container.textContent!.split(message)).toHaveLength(2)
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe('Session failed')
    expect(screen.getByText(/this task resumes automatically at/)).toBeTruthy()
  })

  it('a failure already scheduled to resume itself offers no extra Continue', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'Claude AI usage limit reached',
          autoResumeAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toBe(
      'Session failed — Claude AI usage limit reached',
    )
    expect(document.querySelector('[data-slot="footer-continue"]')).toBeNull()
  })

  it('an idle-closed run says so without a failure, and its Continue is still the action', async () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'the session closed after inactivity before the task declared completion — continue to resume it',
          idleClosedAt: '2026-11-04T10:00:00.000Z',
          steps: [
            { id: 'task', name: 'Do the task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
          ],
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const footer = document.querySelector('[data-slot="thread-footer"]') as HTMLElement
    expect(footer.textContent).toContain('Closed after inactivity — Continue to pick it up')
    expect(footer.textContent).not.toContain('Session failed')
    await waitFor(() => expect(document.querySelector('[data-slot="footer-continue"]')).not.toBeNull())
  })

  it('the same advice stays plain text when there is no session to continue', () => {
    renderView(
      <ThreadView
        run={run('failed', { error: 'the session closed after inactivity — continue to resume it' })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="footer-continue"]')).toBeNull()
    expect(document.querySelector('[data-slot="thread-footer"]')?.textContent).toContain('continue to resume it')
  })

  it('closed but resumable → the composer stays enabled, and sending is Continue', async () => {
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
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    await waitFor(() => expect(textarea.disabled).toBe(false))
    expect(textarea.placeholder).toBe('Continue — add a prompt, or send to just reopen the session…')
    expect((screen.getByLabelText('Continue') as HTMLButtonElement).disabled).toBe(false)
    expect(document.querySelector('[data-slot="follow-up-engine"]')).not.toBeNull()

    fireEvent.pointerDown(screen.getAllByRole('button', { name: /^Agent:/ })[0]!)
    const badgeMenu = await screen.findByRole('menu')
    const headerModel = badgeMenu.querySelector(
      '[data-slot="agent-badge-engine-picker"] [data-slot="follow-up-model-pill"]',
    ) as HTMLElement
    expect(headerModel).not.toBeNull()
    fireEvent.pointerDown(headerModel)
    let opus: HTMLElement | undefined
    await waitFor(() => {
      opus = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('opus'))
      expect(opus).toBeDefined()
    })
    fireEvent.click(opus as HTMLElement)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Model' }).textContent).toContain('opus'))
  })

  /** #472 — stacked messages render as their own bubbles, after the task. */
  it('renders one bubble per stacked message, in order, with their images', () => {
    renderView(
      <ThreadView
        run={run('queued', {
          queuedMessages: [
            { id: 'm1', text: 'also update the changelog', createdAt: '2026-07-21T10:00:00.000Z' },
            {
              id: 'm2',
              text: 'and bump the version',
              images: ['/api/v1/runs/r1/images/pasted-1.png'],
              createdAt: '2026-07-21T10:01:00.000Z',
            },
          ],
        })}
        thread={reduceThread([])}
      />,
    )
    const bubbles = [...document.querySelectorAll('[data-slot="user-bubble"]')].map(
      (b) => b.textContent ?? '',
    )
    expect(bubbles[0]).toContain('Summarize what this project does.')
    expect(bubbles[1]).toContain('also update the changelog')
    expect(bubbles[2]).toContain('and bump the version')
    expect(
      document.querySelector('img[src="/api/v1/runs/r1/images/pasted-1.png"]'),
    ).not.toBeNull()
  })

  /**
   * The no-regression assertion, at the row-builder level rather than the DOM:
   * an absent stack and an empty one must produce the same rows, and a run with
   * no stack must produce exactly today's rows. Asserting on the shared row builder's
   * keys keeps this free of Radix's per-render generated ids.
   */
  it('builds the same rows whether the stack is absent or empty', () => {
    const keys = (extra: Partial<ApiRun>) =>
      transcriptRows(run('queued', extra)).map((r) => r.key)

    const absent = keys({})
    expect(absent[0]).toBe('task')
    expect(absent.some((k) => k.startsWith('queued:'))).toBe(false)
    expect(keys({ queuedMessages: [] })).toEqual(absent)
  })

  it('inserts the stacked rows directly after the task row, in order', () => {
    const keys = transcriptRows(
      run('queued', {
        queuedMessages: [
          { id: 'm1', text: 'one', createdAt: '2026-07-21T10:00:00.000Z' },
          { id: 'm2', text: 'two', createdAt: '2026-07-21T10:01:00.000Z' },
        ],
      }),
    ).map((r) => r.key)

    expect(keys.slice(0, 3)).toEqual(['task', 'queued:m1', 'queued:m2'])
    expect(keys.slice(3)).toEqual(
      transcriptRows(run('queued')).map((r) => r.key).slice(1),
    )
  })

})
