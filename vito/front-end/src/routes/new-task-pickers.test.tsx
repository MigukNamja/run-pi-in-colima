import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { writeDraft } from './new-task-draft'
import { HEALTH_NO_GIT, REPO_NO_GIT, MODELS, WORKSPACE_CONFIG } from './new-task-test-fixtures'
import { installNewTaskHooks, serve, renderNewTask, textarea, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('picker data flows', () => {
  it('hides the runner pill on a single-backend host (legacy rule)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull()
  })

  it('the model pill offers the store: auto first, then the host store ids verbatim (#518)', async () => {
    serve()
    renderNewTask()
    await pillReady()

    const modelPill = () => document.querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(modelPill().textContent).toContain('auto')
    fireEvent.pointerDown(modelPill())
    const options = await screen.findAllByRole('menuitemradio')
    const names = options.map((o) => o.textContent)
    expect(names).toHaveLength(14)
    expect(names[0]).toContain('auto')
    expect(names[1]).toContain('GLMv5.3f')
    expect(names).toContain('tensorx/qwen/qwen3.8-2.4t-a95b')
    expect(names).not.toContain(expect.stringContaining('gpt-5.1'))
    expect(names).not.toContain(expect.stringContaining('claude-opus-4.8'))
    fireEvent.click(options.find((o) => o.textContent?.includes('qwen3.8-2.4t-a95b')) as HTMLElement)
    await waitFor(() => expect(modelPill().textContent).toContain('qwen3.8-2.4t-a95b'))
    fireEvent.change(textarea(), { target: { value: 'Pin the pi model' } })
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'pi', model: 'tensorx/qwen/qwen3.8-2.4t-a95b' })
  })

  it('the model pill falls back to auto alone while the store is unreachable, and never resurrects the removed presets', async () => {
    serve({ models: { runner: 'pi', models: [], source: 'unavailable', stale: false } })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('auto')])
    expect(screen.queryByText('Latest pi models unavailable')).not.toBeNull()
  })

  it('the model pill names a stale catalog, and keeps the store ids it already answered with', async () => {
    serve({ models: { ...MODELS, stale: true } })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    expect(screen.queryByText('Using cached pi model list')).not.toBeNull()
  })

  it('drops a persisted model preset that belongs to another runner', async () => {
    writeDraft({
      text: '', source: null, model: 'opus', reasoningEffort: null, variants: 1,
      worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
    })
    serve()
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.some((option) => option.textContent?.includes('Deep reasoning'))).toBe(false)
  })

  describe('the run-mode note (#793)', () => {
    const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

    it('promises isolation only while the run will actually get a worktree', async () => {
      serve()
      renderNewTask()
      await pillReady()
      expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')

      fireEvent.click(document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement)
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })

    it('explains a non-git folder rather than warning about a checkout', async () => {
      serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
      renderNewTask()
      await pillReady()
      expect(note())
        .toBe('Runs in place — no git repository detected, so there is no worktree to isolate in.')
    })

    it('follows the workspace Worktree-off policy, not just an explicit click', async () => {
      serve({
        workspaceConfig: {
          ...WORKSPACE_CONFIG,
          composerDefaults: { ...WORKSPACE_CONFIG.composerDefaults!, inheritedWorktree: false },
        },
      })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(note())
        .toBe('Runs in the repo working tree — your checkout is modified directly.'))
    })
  })
})
