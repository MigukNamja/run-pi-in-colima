import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, line, renderView, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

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

  it('keeps provider authorization recovery visible after the run reaches done', () => {
    const authRequired = [
      line(1, 'provider-auth-required', { provider: 'codex', authFailureId: 'incident-1' }),
      line(2, 'done'),
    ]
    renderView(<ThreadView run={run('done')} thread={reduceThread(authRequired)} />)

    const card = screen.getByRole('group', { name: /Codex · .* is signed out/ })
    expect(card.closest('[data-slot="provider-auth-required"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: /^Reconnect/ })).toBeTruthy()
    expect(card.textContent).toContain('Reconnect, then Continue the task.')
    expect(card.textContent).not.toContain('continues from the same session')
  })

  it('a run parked on an expired login carries the reconnect card in its dock when the transcript has none', () => {
    const parked = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'default', at: '2026-11-18T10:00:00Z' }
    renderView(<ThreadView run={run('waiting', { parked })} thread={reduceThread([line(1, 'done')])} />)
    expect(screen.getByRole('group', { name: /Claude Code · .* is signed out/ })).toBeTruthy()
    expect(document.querySelector('[data-slot="sign-in-hint"]')).toBeNull()
  })

  it('a parked run whose transcript already shows the card gets only the dock hint', () => {
    const parked = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'default', at: '2026-11-18T10:00:00Z' }
    const events = [line(1, 'provider-auth-required', { provider: 'claude', authFailureId: 'incident-1' })]
    renderView(<ThreadView run={run('waiting', { parked })} thread={reduceThread(events)} />)
    expect(screen.getAllByRole('group', { name: /Claude Code · .* is signed out/ })).toHaveLength(1)
    expect(document.querySelector('[data-slot="sign-in-hint"]')).not.toBeNull()
  })

  it('a running run clocks its open turn and last activity on the Working… line; a closed run shows none', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-07-14T12:01:00.000Z'))
      const events = [
        { ...line(1, 'turn.started', { turnId: 'turn_1' }), ts: '2026-07-14T12:00:00.000Z' },
        {
          ...line(2, 'item.completed', {
            item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'Working on it.' },
          }),
          ts: '2026-07-14T12:00:40.000Z',
        },
      ]
      renderView(<ThreadView run={run('running')} thread={reduceThread(events, { activeTurn: true })} />)
      expect(document.querySelector('[data-slot="working-elapsed"]')?.textContent).toBe('1m 00s')
      expect(document.querySelector('[data-slot="working-last-activity"]')?.textContent).toContain('(20s ago)')

      cleanup()
      renderView(<ThreadView run={run('done')} thread={reduceThread(events)} />)
      expect(document.querySelector('[data-slot="working-indicator"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an issue-subject closed run links its DISCOVERED issue URL, never the incidental PR (#526)', () => {
    const issueRun = run('done', {
      markerRefs: { issue: 524 },
      referencedIssueUrl: 'https://github.com/o/r/issues/524',
      referencedPullRequestUrl: 'https://github.com/o/r/pull/454',
    })
    renderView(<ThreadView run={issueRun} thread={reduceThread([line(1, 'done')])} />)

    const issueLink = document.querySelector('[data-slot="issue-link"]')
    expect(issueLink?.getAttribute('href')).toBe('https://github.com/o/r/issues/524')
    expect(document.querySelector('[data-slot="thread-footer"] [data-slot="pr-link"]')).toBeNull()
  })

  it('renders the task as the leading user bubble and the v1 reply as another', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const bubbles = document.querySelectorAll('[data-slot="user-bubble"]')
    expect(bubbles).toHaveLength(2)
    expect(bubbles[0]!.textContent).toContain('Summarize what this project does.')
    expect(bubbles[1]!.textContent).toContain('Thanks!')
    expect(bubbles[1]!.textContent).toContain('2 images attached')
  })

  it('turns the screenshot-shaped provisional marker into option cards without exposing JSON', () => {
    const questions = [
      {
        header: 'Who books',
        question: 'Who should be able to create bookings in v1?',
        multiSelect: false,
        options: [
          { label: 'Staff only', description: 'Backend/admin CRUD only for v1' },
          { label: 'Staff + customer self-service', description: 'Also let customers book through the portal' },
        ],
      },
    ]
    const raw = `later:\n\nCEZ:ASK ${JSON.stringify({ questions })}`
    const events = [
      line(1, 'item.completed', {
        item: { kind: 'message', id: 'ask-message', role: 'assistant', text: raw },
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(events, { activeTurn: true })} />)
    expect(document.body.textContent).toContain('later:')
    expect(document.body.textContent).not.toContain('CEZ:ASK')

    cleanup()
    const settled = [...events, line(2, 'ask.requested', { requestId: 'ask-screenshot', questions })]
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(settled)} />)
    expect(document.body.textContent).not.toContain('CEZ:ASK')
    expect(screen.getByText('Staff only')).not.toBeNull()
    expect(screen.getByText('Staff + customer self-service')).not.toBeNull()
  })

  it('renders assistant messages as markdown, not raw text', async () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    await waitFor(() => {
      const strong = document.querySelector('[data-slot="assistant-message"] [data-streamdown="strong"]')
      expect(strong?.textContent).toBe('cockpit')
    })
    expect(document.querySelector('[data-slot="assistant-message"]')?.textContent).not.toContain('**')
  })

  it('renders USER messages as markdown too, not raw text (#524)', async () => {
    const events = [
      line(1, 'user-message', { text: 'Fix **now**: see https://github.com/acme/demo/issues/142' }),
    ]
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(events)} />)

    await waitFor(() => {
      const strong = document.querySelector('[data-slot="user-bubble"] [data-streamdown="strong"]')
      expect(strong?.textContent).toBe('now')
    })
    const bubble = [...document.querySelectorAll('[data-slot="user-bubble"]')].at(-1)
    expect(bubble?.textContent).not.toContain('**')
  })

  it('dims lifecycle lines and shows the tool card + folded reasoning', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const notes = [...document.querySelectorAll('[data-slot="note-line"]')]
    expect(notes.map((n) => n.getAttribute('data-tone'))).toEqual(['dim', 'dim'])
    expect(notes[1]!.textContent).toContain('worktree ready')

    const toolCard = document.querySelector('[data-slot="tool-card"]')
    expect(toolCard?.textContent).toContain('Ran')
    expect(toolCard?.textContent).toContain('npm test')
    expect(toolCard?.getAttribute('data-status')).toBe('completed')

    expect(document.querySelector('[data-slot="reasoning"]')?.textContent).toContain('Thinking — Considering the layout…')
  })

  it('shows the header title (auto-summary, never the raw title) and the status pill', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Do the thing')
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('Asked')
  })

  it('waiting → the paused hint (pulsing dot) in the dock, right above an ENABLED composer', () => {
    renderView(<ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />)
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="paused-hint"]')
    expect(hint?.textContent).toContain('The agent is paused, waiting for your reply')
    expect(hint?.querySelector('[data-slot="status-dot"]')).not.toBeNull()
    const end = hint?.querySelector('[data-slot="end-session"]')
    expect(end?.className).toContain('whitespace-nowrap')
    expect(end?.className).toContain('pointer-coarse:max-md:min-h-11')
    expect(hint?.querySelector('[aria-hidden="true"].max-sm\\:hidden')?.textContent).toBe('·')
    expect(document.querySelector('[data-slot="thread-footer"]')).toBeNull()
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(false)
    expect(textarea.placeholder).toBe('Reply — / for skills, @ for files…')
  })

  it('budget-stopped waiting → explains the spend brake with spent and ceiling', () => {
    renderView(
      <ThreadView
        run={run('waiting', {
          costUsd: 20.83,
          dispatch: { rootRunId: 'root', budgetUsd: 10, overBudget: true },
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    expect(document.querySelector('[data-slot="budget-hint"]')?.textContent).toContain(
      'Budget reached — spent $20.83 of $10.00; send a message to continue.',
    )
    expect(document.querySelector('[data-slot="paused-hint"]')).toBeNull()
    expect(document.querySelector('[data-slot="pill"]')?.textContent).toContain('Budget reached')
  })

  it('failed by a transient provider error → the dock says it retries, not that a limit was hit', () => {
    renderView(
      <ThreadView
        run={run('failed', {
          error: 'step "work" failed: API Error: 529 Overloaded',
          autoResumeAt: '2026-08-03T17:00:30.000Z',
          autoResumeReason: 'transient',
        })}
        thread={reduceThread(EVENTS)}
      />,
    )
    const hint = document.querySelector('[data-slot="thread-dock"] [data-slot="auto-resume-hint"]')
    expect(hint?.textContent).toContain('Temporary provider failure — this task retries automatically at')
    expect(hint?.textContent).not.toContain('Usage limit')
  })

})
