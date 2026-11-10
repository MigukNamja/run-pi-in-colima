/** @vitest-environment jsdom */
/**
 * #520 — the cockpit's facts-only run page.
 *
 * `RunFacts` renders exactly what the steward's `GET /api/v1/runs/:id` projection answers —
 * status, task, model, branch, worktree, container, timestamps, attachment names — and nothing
 * it does not (no transcript, diff, terminal or composer). The polling rule stops at a terminal
 * status and never before.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { RunFacts, runPollInterval } from '@/routes/task-workspace/task-workspace'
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

describe('the facts-only run page (#520)', () => {
  it('renders the run facts a steward answers: status, task, model, branch, worktree, container, timestamps, attachment names', () => {
    const { container } = render(<RunFacts run={RUNNING} />)

    expect(screen.getByText('ship the cockpit', { selector: 'h1' })).toBeInTheDocument()
    expect(statusSlot(container)).toHaveTextContent('running')
    expect(screen.getByText('greenpt/glm-5.3-flash')).toBeInTheDocument()
    expect(screen.getByText('vito/20261109-101010-abc123')).toBeInTheDocument()
    expect(screen.getByText('/tmp/vito-worktrees/20261109-101010-abc123')).toBeInTheDocument()
    expect(screen.getByText('vito-20261109-101010-abc123')).toBeInTheDocument()
    expect(screen.getByText(/2026-11-09T10:10:10\.000Z/)).toBeInTheDocument()
    expect(screen.getByText(/2026-11-09T10:10:11\.000Z/)).toBeInTheDocument()
    expect(screen.getByText('shot.png')).toBeInTheDocument()
    expect(screen.getByText('notes.txt')).toBeInTheDocument()
    expect(screen.getByText('ship the cockpit second line')).toBeInTheDocument()
  })

  it('a failed run shows the exit reason as an alert; a queued one shows honest empties, not invented facts', () => {
    const { container, rerender } = render(<RunFacts run={FAILED} />)
    expect(screen.getByRole('alert')).toHaveTextContent('boom: orchestrator exploded')

    rerender(<RunFacts run={QUEUED} />)
    expect(statusSlot(container)).toHaveTextContent('queued')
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
