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

  it('shows the runner pill with >1 backend, and switching runner swaps the model presets', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const runnerPill = () => document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    await waitFor(() => expect(runnerPill()).not.toBeNull())
    expect(runnerPill().textContent).toContain('claude')

    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('opus'), expect.stringContaining('sonnet')]),
    )
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))

    fireEvent.pointerDown(runnerPill())
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('codex')) as HTMLElement)
    await waitFor(() => expect(runnerPill().textContent).toContain('codex'))
    expect((document.querySelector('[data-slot="model-pill"]') as HTMLElement).textContent).toContain('auto')
    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    await waitFor(() => {
      const labels = screen.getAllByRole('menuitemradio').map((o) => o.textContent ?? '')
      expect(labels.some((l) => l.includes('gpt-future'))).toBe(true)
      expect(labels.some((l) => l.includes('opus'))).toBe(false)
    })
  })

  it('shows effort only for a concrete discovered Codex model and posts an explicit choice', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('codex')) as HTMLElement)

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('codex'))
    await openOptions()
    expect(document.querySelector('[data-slot="effort-pill"]')).toBeNull()
    fireEvent.pointerDown(inPanel('Model'))
    let discovered: HTMLElement | undefined
    await waitFor(() => {
      discovered = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('gpt-future'))
      expect(discovered).toBeDefined()
    })
    fireEvent.click(discovered as HTMLElement)
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')).not.toBeNull())

    fireEvent.pointerDown(document.querySelector('[data-slot="effort-pill"]') as HTMLElement)
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('high')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'Think it through' } })
    await startTask()

    expect(postedBody()).toMatchObject({
      task: 'Think it through',
      runner: 'codex',
      model: 'gpt-future',
      reasoningEffort: 'high',
    })
  })

  it('offers the Claude CLI\'s own effort levels for a discovered Claude model (#808)', async () => {
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    await openOptions()

    expect(document.querySelector('[data-slot="effort-pill"]')).toBeNull()
    fireEvent.pointerDown(inPanel('Model'))
    let opus: HTMLElement | undefined
    await waitFor(() => {
      opus = screen.getAllByRole('menuitemradio').find((option) => option.textContent?.includes('Opus 5'))
      expect(opus).toBeDefined()
    })
    fireEvent.click(opus as HTMLElement)
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')?.textContent).toBe('default'))

    fireEvent.pointerDown(document.querySelector('[data-slot="effort-pill"]') as HTMLElement)
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('max')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'Think hard' } })
    await startTask()

    expect(postedBody()).toMatchObject({ task: 'Think hard', model: 'opus', reasoningEffort: 'max' })
  })

  it('excludes disconnected providers from the runner choices even when health detects them', async () => {
    serve({ health: HEALTH_ALL, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const runnerPill = document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    fireEvent.pointerDown(runnerPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('claude'),
      expect.stringContaining('codex'),
    ])
    expect(options.some((option) => option.textContent?.includes('opencode'))).toBe(false)
  })

  it('excludes connected but disabled providers while retaining an enabled runner choice', async () => {
    serve({
      health: HEALTH_ALL,
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: false },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'connected', enabled: false },
          { provider: 'cursor', status: 'connected', enabled: false },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
    expect(textarea().disabled).toBe(false)
  })

  it('offers Cursor in the runner pill when the provider is connected and enabled', async () => {
    serve({
      health: {
        ...HEALTH,
        checks: [
          { name: 'claude', available: true },
          { name: 'codex', available: true },
          { name: 'cursor', available: true },
          { name: 'git', available: true },
        ],
      },
      providerStatus: {
        providers: [
          { provider: 'claude', status: 'connected', enabled: true },
          { provider: 'codex', status: 'disconnected', enabled: true },
          { provider: 'opencode', status: 'not-installed', enabled: true },
          { provider: 'cursor', status: 'connected', enabled: true },
        ],
      },
    })
    renderNewTask()
    await pillReady()

    const runnerPill = document.querySelector('[data-slot="runner-pill"]') as HTMLElement
    await waitFor(() => expect(runnerPill).not.toBeNull())
    fireEvent.pointerDown(runnerPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('claude'),
      expect.stringContaining('cursor'),
    ])
  })

  it('drops a persisted model preset that belongs to another runner', async () => {
    writeDraft({
      text: '', source: null, runner: 'codex', agentProfile: null, model: 'claude-opus-4-8', reasoningEffort: null, variants: 1,
      worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
    })
    serve({ health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    await waitFor(() => expect(modelPill.textContent).toContain('auto'))
    fireEvent.pointerDown(modelPill)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.some((option) => option.textContent?.includes('claude-opus-4-8'))).toBe(false)
  })

  describe('the run-mode note (#793)', () => {
    const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent

    it('promises isolation only while the run will actually get a worktree', async () => {
      serve()
      renderNewTask()
      await pillReady()
      expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')

      await openOptions()
      await pickPill('isolation-pill', 'in place')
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
