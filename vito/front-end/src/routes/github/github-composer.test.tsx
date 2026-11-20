import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { jsonResponse, stubFetch } from './github-test-harness'
import { BASE, baseWith, installGithubHooks, openDetail, waitForAgentRunEnabled } from './github-test-ui'

installGithubHooks()

describe('⌘/Ctrl+Enter submits the follow-up composer (#408 item 5)', () => {
  it('Ctrl+Enter runs the agent', async () => {
    const sent = stubFetch()
    await openDetail()
    await waitForAgentRunEnabled()

    const textarea = screen.getByLabelText('Custom prompt')
    fireEvent.change(textarea, { target: { value: 'go' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(
        true,
      ),
    )
  })

  it('⌘+Enter (metaKey) also runs the agent', async () => {
    const sent = stubFetch()
    await openDetail()
    await waitForAgentRunEnabled()

    const textarea = screen.getByLabelText('Custom prompt')
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })

    await waitFor(() =>
      expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(
        true,
      ),
    )
  })

  it('a bare Enter does NOT submit — it is a multi-line instructions box', async () => {
    const sent = stubFetch()
    await openDetail()

    const textarea = screen.getByLabelText('Custom prompt')
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(
      false,
    )
  })

  it('Shift+Ctrl+Enter does not submit — Shift wins, same rule as the thread composer', async () => {
    const sent = stubFetch()
    await openDetail()

    const textarea = screen.getByLabelText('Custom prompt')
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, shiftKey: true })

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sent.some((request) => request.method === 'POST' && request.path === '/api/v1/runs')).toBe(
      false,
    )
  })
})

describe('templates assigned to a skill auto-apply when a skill is picked', () => {
  const ASSIGNED = {
    'GET /api/v1/ui-state': () =>
      jsonResponse({
        promptTemplates: [
          { id: 'assigned', label: 'Fix rules', text: 'Follow the fix rules.', skills: ['om-fix'] },
          { id: 'manual', label: 'Manual', text: 'Never auto.' },
        ],
      }),
  }

  /** Toggle a skill. The picker is multi-select and STAYS open after a toggle, so only open it
   *  when it is not already showing — clicking the trigger again would close it instead. */
  const pickSkill = async (name: string) => {
    const selector = `[data-slot="gh-skill-option"][data-skill="${name}"]`
    if (document.querySelector(selector) === null) {
      fireEvent.click(document.querySelector('[data-slot="gh-skills-trigger"]')!)
      await waitFor(() => expect(document.querySelector(selector)).not.toBeNull())
    }
    fireEvent.click(document.querySelector(selector)!)
  }

  it('fills an untouched prompt box with the assigned template, and only that one', async () => {
    stubFetch(ASSIGNED)
    await openDetail()

    await pickSkill('om-fix')
    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith('Follow the fix rules.'),
      ),
    )
  })

  it('deselecting the skill takes the auto-applied text back out again, leaving the reference', async () => {
    stubFetch(ASSIGNED)
    await openDetail()

    await pickSkill('om-fix')
    await waitFor(() =>
      expect(screen.getByLabelText('Custom prompt')).toHaveProperty(
        'value',
        baseWith('Follow the fix rules.'),
      ),
    )

    await pickSkill('om-fix')
    await waitFor(() => expect(screen.getByLabelText('Custom prompt')).toHaveProperty('value', BASE))
  })

  it('NEVER overwrites a prompt the user already typed in', async () => {
    stubFetch(ASSIGNED)
    await openDetail()

    fireEvent.change(screen.getByLabelText('Custom prompt'), { target: { value: 'my own words' } })
    await pickSkill('om-fix')

    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-skill-chip"][data-skill="om-fix"]')).not.toBeNull(),
    )
    expect(screen.getByLabelText('Custom prompt')).toHaveProperty('value', 'my own words')
  })

  it('a skill with no template assigned to it leaves the box alone', async () => {
    stubFetch(ASSIGNED)
    await openDetail()

    await pickSkill('g-review')
    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-skill-chip"][data-skill="g-review"]')).not.toBeNull(),
    )
    expect(screen.getByLabelText('Custom prompt')).toHaveProperty('value', BASE)
  })
})
