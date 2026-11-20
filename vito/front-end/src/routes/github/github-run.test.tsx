import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ISSUE_142 } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, openDetail, promptField, selectSkill, waitForAgentRunEnabled } from './github-test-ui'

installGithubHooks()

describe('the hand-to-agent run (legacy three-way body)', () => {
  it('nothing selected → quick-task, and the queued affordance links the new run', async () => {
    const sent = stubFetch()
    await openDetail()
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())
    const posted = sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')
    expect(posted?.body).toMatchObject({ workflow: 'quick-task' })
    expect((posted?.body as { task: string }).task).toContain('Fix GitHub issue #142')
    expect((posted?.body as { task: string }).task).toContain(ISSUE_142.url)

    expect(document.querySelector('[data-slot="gh-view-run"]')?.getAttribute('href')).toBe('/tasks/run-1')
    expect(document.querySelector('[data-slot="gh-queued-flag"]')).not.toBeNull()
  })

  it('confirms the hand-off with a toast — the inline affordance is off-screen on a phone', async () => {
    stubFetch()
    await openDetail()
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(screen.getByText('Added to the queue — issue #142')).toBeTruthy())
    expect(document.querySelector('[data-slot="toast"]')?.getAttribute('data-tone')).toBe('default')
  })

  it('a custom prompt is handed over WITH the item reference, not instead of it (#524)', async () => {
    const sent = stubFetch()
    await openDetail()

    fireEvent.change(promptField(), {
      target: { value: 'Port this one to develop and close original PR' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())
    const posted = sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')
    const { task } = posted?.body as { task: string }
    expect(task).toContain('Port this one to develop and close original PR')
    expect(task).toContain('#142')
    expect(task).toContain(ISSUE_142.url)
  })

  it('a selected workflow rides the POST, with toggled skills as a prompt hint', async () => {
    const sent = stubFetch()
    await openDetail()

    fireEvent.click(document.querySelector('[data-slot="gh-workflow-trigger"]')!)
    await waitFor(() => expect(document.querySelector('[data-workflow="ship-it"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-workflow="ship-it"]')!)

    await selectSkill('om-fix')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(true),
    )
    const posted = sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')
    expect(posted?.body).toMatchObject({ workflow: 'ship-it' })
    expect((posted?.body as { task: string }).task).toContain('Use these skills where relevant: om-fix.')
  })

  it('skills without a workflow become the steps chain (spec 008)', async () => {
    const sent = stubFetch()
    await openDetail()

    await selectSkill('om-fix')
    fireEvent.click(document.querySelector('[data-slot="gh-skill-option"][data-skill="g-review"]')!)

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(true),
    )
    const body = sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')
      ?.body as { workflow?: string; steps?: Array<{ id: string; skill: string; prompt: string }> }
    expect(body.workflow).toBeUndefined()
    expect(body.steps).toEqual([
      { id: 'om-fix', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' },
      { id: 'g-review', name: 'g-review', skill: 'g-review', prompt: '{{task}}' },
    ])
  })

  it('a server refusal surfaces as a danger toast and no queued flag', async () => {
    stubFetch({
      'POST /api/v1/runs': () => jsonResponse({ error: 'a task is already running' }, 409),
    })
    await openDetail()
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(screen.getByText('a task is already running')).toBeTruthy())
    expect(document.querySelector('[data-slot="gh-queued"]')).toBeNull()
  })
})

describe('the skills dropdown frequency sort (#408 item 1, re-tiered by #519)', () => {
  it('promotes used skills into "Most used" ahead of locality, frequency descending', async () => {
    stubFetch({
      'GET /api/v1/ui-state': () => jsonResponse({ skillUsage: { 'team-x': 9, 'g-review': 1 } }),
    })
    await openDetail()

    fireEvent.click(document.querySelector('[data-slot="gh-skills-trigger"]')!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="gh-skill-option"]')).toHaveLength(3),
    )
    const options = [...document.querySelectorAll<HTMLElement>('[data-slot="gh-skill-option"]')]
    expect(options.map((option) => option.dataset.skill)).toEqual(['team-x', 'g-review', 'om-fix'])
  })

  it('no usage stats at all falls back to the plain project-first order (#2)', async () => {
    stubFetch()
    await openDetail()

    fireEvent.click(document.querySelector('[data-slot="gh-skills-trigger"]')!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="gh-skill-option"]')).toHaveLength(3),
    )
    const options = [...document.querySelectorAll<HTMLElement>('[data-slot="gh-skill-option"]')]
    expect(options.map((option) => option.dataset.skill)).toEqual(['om-fix', 'team-x', 'g-review'])
  })

  it('a successful hand-off run bumps skillUsage for every selected skill', async () => {
    const sent = stubFetch({
      'GET /api/v1/ui-state': () => jsonResponse({ skillUsage: { 'om-fix': 2 } }),
    })
    await openDetail()

    await selectSkill('om-fix')
    fireEvent.click(document.querySelector('[data-slot="gh-skill-option"][data-skill="g-review"]')!)

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')).toBe(
        true,
      ),
    )
    const put = sent.find((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')
    expect(put?.body).toMatchObject({ skillUsage: { 'om-fix': 3, 'g-review': 1 } })
  })

  it('a run started while ui-state is unavailable skips the bump rather than wiping the map', async () => {
    const sent = stubFetch({
      'GET /api/v1/ui-state': () => jsonResponse({ error: 'nope' }, 404),
    })
    await openDetail()

    await selectSkill('om-fix')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())

    expect(sent.some((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')).toBe(
      false,
    )
  })

  it('picking a workflow only (no skills) never touches skillUsage', async () => {
    const sent = stubFetch()
    await openDetail()

    fireEvent.click(document.querySelector('[data-slot="gh-workflow-trigger"]')!)
    await waitFor(() => expect(document.querySelector('[data-workflow="ship-it"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-workflow="ship-it"]')!)

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())

    expect(sent.some((request) => request.method === 'PUT' && request.path === '/api/v1/ui-state')).toBe(
      false,
    )
  })
})
