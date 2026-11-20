import { act, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetToasts } from '@/components/ui/toaster'
import type { ApiRun } from '@open-mercato/cezar-api-client'

import { liveTurnStart } from './task-thread'
import type { ThreadTurn } from './thread-state'
import { run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('liveTurnStart — where the Working… counter starts', () => {
  const run = { startedAt: '2026-09-23T09:00:00.000Z' } as ApiRun
  const turn = (extra: Partial<ThreadTurn>): ThreadTurn => ({ id: 't', items: [], ...extra })

  it('uses the open turn’s start', () => {
    expect(liveTurnStart(run, { turns: [turn({ startedAt: '2026-09-23T10:00:00.000Z' })] })).toBe(
      '2026-09-23T10:00:00.000Z',
    )
  })

  it('between turns, counts from when the last one closed', () => {
    const closed = turn({
      startedAt: '2026-09-23T10:00:00.000Z',
      completed: { stopReason: 'end_turn', ts: '2026-09-23T10:05:00.000Z' },
    })
    expect(liveTurnStart(run, { turns: [closed] })).toBe('2026-09-23T10:05:00.000Z')
  })

  it('falls back to the run’s own start', () => {
    expect(liveTurnStart(run, { turns: [] })).toBe(run.startedAt)
    expect(liveTurnStart(run, { turns: [turn({})] })).toBe(run.startedAt)
  })
})
