import { act, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'
import type { RunEvent } from '@open-mercato/cezar-api-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, line, renderView, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  it('a plan in the stream → the dock above the composer area + the compact header mirror', () => {
    const withPlan: RunEvent[] = [
      ...EVENTS,
      line(8, 'plan.updated', {
        entries: [
          { content: 'Read the docs', status: 'completed' },
          { content: 'Summarize', status: 'in_progress', activeForm: 'Summarizing' },
          { content: 'Reply', status: 'pending' },
        ],
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(withPlan)} />)
    expect(document.querySelector('[data-slot="plan-dock"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="plan-count"]')?.textContent).toBe('· 1/3')
    expect(document.querySelector('[data-slot="plan-mirror"]')?.textContent).toBe('Plan 1/3')
    expect(document.querySelector('[data-slot="step-rail"]')).toBeNull()
  })

  it.each([
    ['running', false],
    ['done', true],
    ['review', true],
  ] as const)('a %s run → the plan dock settled=%s', (status, settled) => {
    const withPlan: RunEvent[] = [
      ...EVENTS,
      line(8, 'plan.updated', {
        entries: [
          { content: 'Merge main', status: 'completed' },
          { content: 'Resolve conflicts', status: 'in_progress' },
          { content: 'Push', status: 'pending' },
        ],
      }),
    ]
    renderView(<ThreadView run={run(status)} thread={reduceThread(withPlan)} />)
    const dock = document.querySelector('[data-slot="plan-dock"]')!
    expect(dock.getAttribute('data-settled')).toBe(settled ? 'true' : null)
    expect(dock.querySelector('[data-slot="plan-tag"]') === null).toBe(settled)
    expect(dock.querySelector('.animate-pulse') === null).toBe(settled)
    expect(dock.querySelector('[data-slot="plan-unfinished"]') !== null).toBe(settled)
  })

  it('plan-kind tool cards stay out of the thread — the dock is their surface (#382)', () => {
    const todoInput = {
      todos: [
        { content: 'Read the docs', status: 'completed', activeForm: 'Reading the docs' },
        { content: 'Summarize', status: 'in_progress', activeForm: 'Summarizing' },
      ],
    }
    const events: RunEvent[] = [
      line(1, 'turn.started', { turnId: 'turn_1' }),
      line(2, 'item.started', {
        item: { kind: 'tool', id: 'toolu_todo', name: 'TodoWrite', toolKind: 'plan', title: 'Update plan', status: 'running', input: todoInput },
      }),
      line(3, 'plan.updated', { entries: todoInput.todos }),
      line(4, 'item.completed', {
        item: { kind: 'tool', id: 'toolu_todo', name: 'TodoWrite', toolKind: 'plan', title: 'Update plan', status: 'completed', input: todoInput },
      }),
    ]
    renderView(<ThreadView run={run('running')} thread={reduceThread(events)} />)
    expect(document.querySelector('[data-slot="tool-card"]')).toBeNull()
    expect(document.querySelector('[data-slot="plan-dock"]')).not.toBeNull()
  })
})
