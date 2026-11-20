import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type {
  HealthResponse,
} from '@open-mercato/cezar-api-client'

import { HEALTH, SKILLS, WORKFLOWS } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('submit', () => {
  it('applies an interactive skill hint to untouched controls while keeping both overridable', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skills: [{ ...SKILLS[0]!, interactive: true }, SKILLS[1]!] })
    renderNewTask()
    await pillReady('om-fix')

    const autonomous = document.querySelector(
      '[data-slot="autonomous-toggle"]',
    ) as HTMLButtonElement
    const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
    expect(autonomous.getAttribute('aria-checked')).toBe('false')
    expect(worktree.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText(/recommends an interactive run in the current checkout/i)).toBeTruthy()

    fireEvent.click(autonomous)
    fireEvent.click(worktree)
    expect(autonomous.getAttribute('aria-checked')).toBe('true')
    expect(worktree.getAttribute('aria-checked')).toBe('true')
  })

  it('lets a multi-step workflow opt out and submits worktree:false', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({
      workflows: {
        workflows: [
          WORKFLOWS.workflows[0]!,
          {
            name: 'fix-and-verify',
            source: 'file',
            steps: [
              { id: 'fix', name: 'Fix', prompt: '{{task}}' },
              { id: 'verify', name: 'Verify', command: 'npm test' },
            ],
          },
        ],
        issues: [],
      },
    })
    renderNewTask()
    await pillReady('fix-and-verify')

    const worktree = document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
    expect(worktree.disabled).toBe(false)
    fireEvent.click(worktree)
    expect(worktree.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'Run the whole workflow in place' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'fix-and-verify', worktree: false })
  })

  const inboxOffHealth: HealthResponse = {
    ...HEALTH,
    capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
  }
  const followupsToggle = () =>
    document.querySelector('[data-slot="generate-followups-toggle"]')

  it('hides the follow-up toggle when the server has the inbox off', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())
    expect(document.querySelector('[data-slot="autonomous-toggle"]')).not.toBeNull()
  })

  it('posts generateFollowups:false from an inbox-less server', async () => {
    serve({ health: inboxOffHealth })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'No inbox on this server' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
  })

  it('does not overwrite the remembered preference it never offered', async () => {
    serve({ health: inboxOffHealth, uiState: { lastGenerateFollowups: true } })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(followupsToggle()).toBeNull())

    fireEvent.change(textarea(), { target: { value: 'Leave my preference alone' } })
    await startTask()

    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')).toBe(true),
    )
    const persisted = requests
      .filter((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
      .map((r) => r.body as Record<string, unknown>)
    for (const body of persisted) expect(body).not.toHaveProperty('lastGenerateFollowups')
  })

})
