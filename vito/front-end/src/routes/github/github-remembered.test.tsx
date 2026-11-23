import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { WorkflowsResponse } from '@open-mercato/cezar-api-client'
import { githubTaskRef } from '@/lib/github-task'

import { readFollowupPrompt, readFollowupSelection, writeFollowupSelection } from './hand-to-agent-draft'
import { ISSUE_139, ISSUE_142 } from './github-test-fixtures'
import { jsonResponse, stubFetch } from './github-test-harness'
import { BASE, installGithubHooks, openDetail, promptField, promptValue, selectSkill } from './github-test-ui'

installGithubHooks()

describe('the remembered last selection (#408 item 3)', () => {
  it('a repeat hand-off pre-selects the previous workflow + skills on a fresh mount', async () => {
    stubFetch()
    await openDetail()

    fireEvent.click(document.querySelector('[data-slot="gh-workflow-trigger"]')!)
    await waitFor(() => expect(document.querySelector('[data-workflow="ship-it"]')).not.toBeNull())
    fireEvent.click(document.querySelector('[data-workflow="ship-it"]')!)

    await selectSkill('om-fix')
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="gh-skill-chip"]')).toHaveLength(1),
    )

    cleanup()
    stubFetch()
    await openDetail()

    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-workflow-trigger"]')?.textContent).toContain(
        'ship-it',
      ),
    )
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-slot="gh-skill-chip"]')].map(
        (chip) => chip.dataset.skill,
      ),
    ).toEqual(['om-fix'])
  })
})

/**
 * Remembering the pick gave it a lifetime beyond the files that justify it. A workflow can be
 * renamed, a skill deleted — and because every cockpit shares one `localhost:<port>` origin
 * (`pickPort`, src/index.ts), a name can even arrive from a DIFFERENT repo's cockpit, where it
 * never existed here. What is restored must be checked against the catalog, or Run POSTs a name
 * the server 404s on, on every press and every reload.
 */
describe('a remembered pick the catalog no longer has (#408)', () => {
  const WITHOUT_SHIP_IT: WorkflowsResponse = {
    workflows: [{ name: 'quick-task', description: 'one step', steps: [], source: 'built-in', capabilities: { push: true, openPr: true, postToGithub: true } }],
    issues: [],
  }

  it('a workflow deleted since it was remembered is dropped from the trigger, the POST and storage', async () => {
    writeFollowupSelection({ workflow: 'ship-it', skills: [] })
    const sent = stubFetch({ 'GET /api/v1/workflows': () => jsonResponse(WITHOUT_SHIP_IT) })
    await openDetail()

    const trigger = () => document.querySelector('[data-slot="gh-workflow-trigger"]')
    await waitFor(() => expect(trigger()?.textContent).not.toContain('ship-it'))
    expect(trigger()?.textContent).toContain('workflow')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())
    expect(sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')?.body)
      .toMatchObject({ workflow: 'quick-task' })
    expect(readFollowupSelection().workflow).toBeNull()
  })

  it('a remembered workflow that still exists survives — the guard only drops the unknown', async () => {
    writeFollowupSelection({ workflow: 'ship-it', skills: [] })
    const sent = stubFetch()
    await openDetail()

    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-workflow-trigger"]')?.textContent).toContain('ship-it'),
    )
    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(true),
    )
    expect(sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')?.body)
      .toMatchObject({ workflow: 'ship-it' })
  })

  it('a deleted skill is dropped from the chips, the counter AND the POST — never shown but unsent', async () => {
    writeFollowupSelection({ workflow: null, skills: ['om-fix', 'deleted-skill'] })
    const sent = stubFetch()
    await openDetail()

    await waitFor(() => expect(document.querySelectorAll('[data-slot="gh-skill-chip"]')).toHaveLength(1))
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-slot="gh-skill-chip"]')].map((chip) => chip.dataset.skill),
    ).toEqual(['om-fix'])
    expect(document.querySelector('[data-slot="gh-skills-trigger"]')?.textContent).toContain('· 1')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(true),
    )
    const body = sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')?.body as {
      steps?: Array<{ skill: string }>
    }
    expect(body.steps?.map((step) => step.skill)).toEqual(['om-fix'])
  })
})

describe('the follow-up prompt draft (#408 item 4)', () => {
  it('typed instructions persist when navigating away and back to the same item', async () => {
    stubFetch()
    await openDetail()

    fireEvent.change(promptField(), { target: { value: 'Also add a test.' } })
    await waitFor(() => expect(promptValue()).toBe('Also add a test.'))

    fireEvent.click(document.querySelector('[data-slot="gh-row"][data-number="139"]')!)
    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-detail-inner"]')?.textContent).toContain(
        'Add --json flag',
      ),
    )
    expect(promptValue()).toBe(githubTaskRef(ISSUE_139))

    fireEvent.click(document.querySelector('[data-slot="gh-row"][data-number="142"]')!)
    await waitFor(() => expect(promptValue()).toBe('Also add a test.'))
  })

  it('an untouched box stores no draft — the pre-fill leaves no trace (#524)', async () => {
    stubFetch()
    await openDetail()

    await waitFor(() => expect(promptValue()).toBe(BASE))
    expect(readFollowupPrompt(ISSUE_142.url)).toBe('')
  })

  it('a page reload restores the draft too (localStorage, not just component state)', async () => {
    stubFetch()
    await openDetail()
    fireEvent.change(promptField(), { target: { value: 'do not lose me' } })
    await waitFor(() => expect(promptValue()).toBe('do not lose me'))

    cleanup()
    stubFetch()
    await openDetail()
    await waitFor(() => expect(promptValue()).toBe('do not lose me'))
  })

  it('a successful run spends that item’s draft', async () => {
    stubFetch()
    await openDetail()
    fireEvent.change(promptField(), { target: { value: 'spend me' } })
    await waitFor(() => expect(promptValue()).toBe('spend me'))

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())

    cleanup()
    stubFetch()
    await openDetail()
    expect(promptValue()).toBe(BASE)
  })

  it('spending the draft clears the textarea THERE AND THEN, not only on the next mount', async () => {
    stubFetch()
    await openDetail()
    fireEvent.change(promptField(), { target: { value: 'spend me' } })
    await waitFor(() => expect(promptValue()).toBe('spend me'))

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="gh-queued"]')).not.toBeNull())

    await waitFor(() => expect(promptValue()).toBe(BASE))
    expect(readFollowupPrompt(ISSUE_142.url)).toBe('')
  })
})
