/** @vitest-environment jsdom */
/**
 * #520 — the cockpit's facts-only run page, and #522 — the socket layer on top of its poll.
 *
 * `RunFacts` renders exactly what the steward's `GET /api/v1/runs/:id` projection answers —
 * status, task, model, branch, worktree, container, timestamps, attachment names — and nothing
 * it does not (no transcript, diff, terminal or composer). The polling rule stops at a terminal
 * status and never before. `mergeRunStatus` is the fold that carries a live `run:<id>` frame
 * into the cached record between polls.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { RunFacts, mergeRunStatus, runPollInterval } from '@/routes/task-workspace/task-workspace'
import type { ApiRun } from '@open-mercato/cezar-api-client'

const RUNNING: ApiRun = {
  id: '20261109-101010-abc123',
  title: 'ship the cockpit',
  task: 'ship the cockpit\nsecond line',
  workflow: 'direct',
  runner: 'pi',
  status: 'running',
  model: 'greenpt/glm-5.3-flash',
  branch: 'vito/20261109-101010-abc123',
  baseBranch: 'main',
  worktreePath: '/tmp/vito-worktrees/20261109-101010-abc123',
  container: { name: 'vito-20261109-101010-abc123' },
  taskImages: ['shot.png', 'notes.txt'],
  createdAt: '2026-11-09T10:10:10.000Z',
  startedAt: '2026-11-09T10:10:11.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
}

const FAILED: ApiRun = {
  ...RUNNING,
  id: '20261109-102020-def456',
  status: 'failed',
  startedAt: '2026-11-09T10:20:21.000Z',
  finishedAt: '2026-11-09T10:21:00.000Z',
  closedAt: '2026-11-09T10:21:00.000Z',
  error: 'boom: orchestrator exploded',
}

const QUEUED: ApiRun = {
  id: '20261109-103030-ghi789',
  title: 'queued run',
  task: 'wait its turn',
  workflow: 'direct',
  runner: 'pi',
  status: 'queued',
  branch: 'vito/20261109-103030-ghi789',
  createdAt: '2026-11-09T10:30:30.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
}

afterEach(cleanup)

function statusSlot(container: HTMLElement): HTMLElement | null {
  return container.querySelector('[data-slot="run-facts-status"]')
}

function statusFrame(run: Pick<ApiRun, 'id' | 'status'>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: 'run-status', id: run.id, status: run.status, startedAt: null, closedAt: null, exitReason: null, ...extra }
}

describe('the facts-only run page (#520)', () => {
  it('renders the run facts a steward answers: status, task, model, branch, worktree, container, timestamps, attachment names', () => {
    const { container } = render(<RunFacts run={RUNNING} />)

    expect(screen.getByText('ship the cockpit', { selector: 'h1' })).not.toBeNull()
    expect(statusSlot(container)?.textContent).toContain('running')
    expect(screen.getByText('greenpt/glm-5.3-flash')).not.toBeNull()
    expect(screen.getByText('vito/20261109-101010-abc123')).not.toBeNull()
    expect(screen.getByText('/tmp/vito-worktrees/20261109-101010-abc123')).not.toBeNull()
    expect(screen.getByText('vito-20261109-101010-abc123')).not.toBeNull()
    expect(screen.getByText(/2026-11-09T10:10:10\.000Z/)).not.toBeNull()
    expect(screen.getByText(/2026-11-09T10:10:11\.000Z/)).not.toBeNull()
    expect(screen.getByText('shot.png')).not.toBeNull()
    expect(screen.getByText('notes.txt')).not.toBeNull()
    expect(screen.getByText('ship the cockpit second line')).not.toBeNull()
  })

  it('a failed run shows the exit reason as an alert; a queued one shows honest empties, not invented facts', () => {
    const { container, rerender } = render(<RunFacts run={FAILED} />)
    expect(screen.getByRole('alert').textContent).toContain('boom: orchestrator exploded')

    rerender(<RunFacts run={QUEUED} />)
    expect(statusSlot(container)?.textContent).toContain('queued')
    expect(screen.queryByRole('alert')).toBeNull()
    const facts = container.querySelector('[data-slot="run-facts"]') as HTMLElement
    expect(facts.textContent).not.toContain('greenpt/glm-5.3-flash')
    expect(facts.textContent).not.toContain('vito-20261109-101010-abc123')
    expect(facts.textContent).toContain('vito/20261109-103030-ghi789')
  })

  it('polls every few seconds while the run can still move, and stops at a terminal status', () => {
    expect(runPollInterval(undefined)).toBe(4000)
    expect(runPollInterval('queued')).toBe(4000)
    expect(runPollInterval('running')).toBe(4000)
    expect(runPollInterval('waiting')).toBe(4000)
    expect(runPollInterval('review')).toBe(4000)
    expect(runPollInterval('done')).toBe(false)
    expect(runPollInterval('failed')).toBe(false)
    expect(runPollInterval('cancelled')).toBe(false)
  })
})

describe('the run:<id> frame fold (#522)', () => {
  it('a queued run going live takes the frame status and its startedAt', () => {
    const queued: ApiRun = { ...QUEUED }
    const next = mergeRunStatus(queued, statusFrame({ id: queued.id, status: 'running' }, { startedAt: '2026-11-09T10:30:35.000Z' }))
    expect(next.status).toBe('running')
    expect(next.startedAt).toBe('2026-11-09T10:30:35.000Z')
    expect(next.task).toBe(queued.task)
  })

  it('a terminal frame closes the run the way the projection would: closedAt becomes finishedAt, a failure carries its reason', () => {
    const next = mergeRunStatus(RUNNING, statusFrame({ id: RUNNING.id, status: 'failed' }, { closedAt: '2026-11-09T10:14:00.000Z', exitReason: 'pi exited 1: boom' }))
    expect(next.status).toBe('failed')
    expect(next.closedAt).toBe('2026-11-09T10:14:00.000Z')
    expect(next.finishedAt).toBe('2026-11-09T10:14:00.000Z')
    expect(next.error).toBe('pi exited 1: boom')

    const done = mergeRunStatus(RUNNING, statusFrame({ id: RUNNING.id, status: 'done' }, { closedAt: '2026-11-09T10:13:00.000Z', exitReason: 'pi exited 0' }))
    expect(done.status).toBe('done')
    expect(done.finishedAt).toBe('2026-11-09T10:13:00.000Z')
    expect(done.error).toBeUndefined()
  })

  it('a frame that is not this run, not a run-status frame, malformed, or a downgrade out of a terminal run, changes nothing', () => {
    expect(mergeRunStatus(RUNNING, statusFrame({ id: 'other-run', status: 'failed' }))).toBe(RUNNING)
    expect(mergeRunStatus(RUNNING, { kind: 'run-usage', id: RUNNING.id, status: 'failed' })).toBe(RUNNING)
    expect(mergeRunStatus(RUNNING, { kind: 'run-status', id: RUNNING.id, status: 7 })).toBe(RUNNING)
    expect(mergeRunStatus(RUNNING, 'queued')).toBe(RUNNING)
    expect(mergeRunStatus(RUNNING, null)).toBe(RUNNING)

    const finished: ApiRun = { ...RUNNING, status: 'done', closedAt: '2026-11-09T10:13:00.000Z', finishedAt: '2026-11-09T10:13:00.000Z' }
    expect(mergeRunStatus(finished, statusFrame({ id: finished.id, status: 'running' }, { startedAt: '2026-11-09T10:10:11.000Z' }))).toBe(finished)
  })

  it('a frame without a transition\'s timestamps moves the status alone and invents nothing', () => {
    const next = mergeRunStatus(RUNNING, statusFrame({ id: RUNNING.id, status: 'waiting' }))
    expect(next.status).toBe('waiting')
    expect(next.startedAt).toBe(RUNNING.startedAt)
    expect(next.finishedAt).toBeUndefined()
    expect(next.error).toBeUndefined()
  })
})
