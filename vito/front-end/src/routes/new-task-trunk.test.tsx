import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type {
  ConfigResponse,
  Skill,
} from '@open-mercato/cezar-api-client'

import { SKILLS } from './new-task-test-fixtures'
import { installNewTaskHooks, serve, renderNewTask, textarea, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('trunk-based projects (spec 2026-10-20-trunk-based-projects)', () => {
  const TRUNK_SKILLS: Skill[] = [
    ...SKILLS,
    { name: 'ingest', description: 'File a note', body: '', path: '/p/ingest.md', source: 'ai' },
    { name: 'ask', description: 'Answer from the notes', body: '', path: '/p/ask.md', source: 'ai' },
  ]
  const TRUNK_CONFIG: Partial<ConfigResponse> = {
    profile: 'trunk',
    taskWorkspace: 'in-place',
    landing: 'auto',
    defaultSkill: 'ingest',
    askSkill: 'ask',
  }
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

  it('files a note in place with the default skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    expect(note()).toContain('review the changes, then Commit lands them on the base branch')
    fireEvent.change(textarea(), { target: { value: '1on1 with Bjorn, I owe him the deck by Friday' } })
    await startTask()
    expect(postedBody()).toMatchObject({
      worktree: false,
      steps: [{ skill: 'ingest' }],
    })
    expect(postedBody()).not.toHaveProperty('readOnly')
    expect(postedBody()).not.toHaveProperty('autonomous')
  })

  it('asks a question read-only with the Ask skill', async () => {
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    fireEvent.change(textarea(), { target: { value: "what's open with Daniel?" } })
    await waitFor(() => expect(document.querySelector('[data-slot="ask-toggle"]')?.getAttribute('aria-checked')).toBe('true'))
    expect(document.querySelector('[data-slot="worktree-toggle"]')).toBeNull()
    await startTask()
    expect(postedBody()).toMatchObject({ readOnly: true, steps: [{ skill: 'ask' }] })
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it('lets the project default win over a Worktree choice remembered from before it changed', async () => {
    localStorage.setItem('cez-new-task-draft', JSON.stringify({ worktree: true }))
    serve({ config: TRUNK_CONFIG, skills: TRUNK_SKILLS })
    renderNewTask()
    await pillReady('ingest')
    const chip = () => document.querySelector('[data-slot="worktree-toggle"]')
    expect(chip()?.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(chip() as HTMLButtonElement)
    await waitFor(() => expect(chip()?.getAttribute('aria-checked')).toBe('true'))
  })

  it('leaves a branch-per-task project without the Ask chip', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="ask-toggle"]')).toBeNull()
  })
})
