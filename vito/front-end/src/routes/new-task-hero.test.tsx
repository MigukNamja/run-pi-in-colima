import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { installNewTaskHooks, requests, serve, renderNewTask, textarea, pngFile, paste, attachmentChips, location, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('the hero surface', () => {
  it('offers one Start action without a plan-mode switcher', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(screen.getByRole('button', { name: 'Start task' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Run mode' })).toBeNull()
  })

  it('renders the hero in the onboarding grammar: title, subtitle, a plain violet surface, and focus lands in the textarea', async () => {
    serve()
    renderNewTask()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('What should the agent work on?')
    expect(screen.getByText('Runs in an isolated worktree — review everything before it lands.')).toBeTruthy()
    expect(document.querySelector('[data-route="new"]')?.hasAttribute('data-onboarding')).toBe(true)
    expect(document.querySelector('[data-route="new"] [data-slot="twinkle-backdrop"]')).toBeNull()
    await pillReady()
    await waitFor(() => expect(document.activeElement).toBe(textarea()))
  })

  it('suggested chips fill the textarea (and only fill — no fetch, no navigation)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    const chips = document.querySelectorAll('[data-slot="suggested-chip"]')
    expect(chips.length).toBe(3)
    fireEvent.click(chips[0] as HTMLElement)
    expect(textarea().value).toContain('failing or flaky test')
    expect(requests.some((r) => r.method === 'POST')).toBe(false)
    expect(location()).toBe('/new')
  })

  it('starts an attachment-only task: empty task text, the attachment in images (telemetry 18c930de)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    paste(textarea(), [pngFile()])
    await waitFor(() => expect(attachmentChips()).toHaveLength(1))

    await startTask()

    const body = postedBody() as { task: string; images?: unknown[] }
    expect(body.task).toBe('')
    expect(body.images).toHaveLength(1)
  })
})
