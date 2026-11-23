import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type {
  Skill,
} from '@open-mercato/cezar-api-client'
import { resetDraft } from './new-task-draft'
import { WORKFLOWS, WORKSPACE_CONFIG } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, location, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('submit', () => {
  it('posts worktree:false after opt-out for every single-step source shape', async () => {
    const cases: Array<{
      label: string
      source?: { source: 'skill' | 'workflow'; ref: string }
      overrides: NonNullable<Parameters<typeof serve>[0]>
      expected: Record<string, unknown>
    }> = [
      {
        label: 'Skill',
        overrides: {},
        expected: { workflow: 'quick-task' },
      },
      {
        label: 'om-fix',
        source: { source: 'skill', ref: 'om-fix' },
        overrides: {},
        expected: { steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }] },
      },
      {
        label: 'one-step',
        source: { source: 'workflow', ref: 'one-step' },
        overrides: {
          workflows: {
            workflows: [
              ...WORKFLOWS.workflows,
              { name: 'one-step', source: 'file', capabilities: { push: true, openPr: true, postToGithub: true }, steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] },
            ],
            issues: [],
          },
        },
        expected: { workflow: 'one-step' },
      },
    ]

    for (const testCase of cases) {
      cleanup()
      resetDraft()
      if (testCase.source) draftSource(testCase.source)
      serve(testCase.overrides)
      renderNewTask()
      await pillReady(testCase.label)
      await openOptions()
      await pickPill('isolation-pill', 'in place')
      expect(isolationPill()?.textContent).toContain('in place')
      fireEvent.change(textarea(), { target: { value: `Run ${testCase.label} in place` } })
      await startTask()
      expect(postedBody()).toMatchObject({ ...testCase.expected, worktree: false })
    }
  })

  it('carries an inherited Worktree-off policy into the submitted payload', async () => {
    serve({
      workspaceConfig: {
        ...WORKSPACE_CONFIG,
        composerDefaults: {
          ...WORKSPACE_CONFIG.composerDefaults!,
          inheritedWorktree: false,
        },
      },
    })
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(isolationPill()?.textContent).toContain('in place')
    fireEvent.change(textarea(), { target: { value: 'Use the environment seed' } })
    await startTask()
    expect(postedBody()).toMatchObject({ workflow: 'quick-task', worktree: false })
  })

  it('picking a model and ×2 variants rides along; {runs} answer navigates to the FIRST variant', async () => {
    serve({ createRun: { runs: [{ id: 'v-a' }, { id: 'v-b' }] } })
    renderNewTask()
    await pillReady()

    fireEvent.pointerDown(document.querySelector('[data-slot="model-pill"]') as HTMLElement)
    let options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('sonnet')) as HTMLElement)
    await waitFor(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0))

    await openOptions()
    fireEvent.pointerDown(document.querySelector('[data-slot="variants-pill"]') as HTMLElement)
    options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((o) => o.textContent?.includes('×2')) as HTMLElement)
    await waitFor(() =>
      expect((document.querySelector('[data-slot="variants-pill"]') as HTMLElement).textContent).toContain('×2'),
    )

    fireEvent.change(textarea(), { target: { value: 'Race two attempts' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Race two attempts',
      workflow: 'quick-task',
      model: 'sonnet',
      variants: 2,
    })
    await waitFor(() => expect(location()).toBe('/tasks/v-a'))
  })

  it('shows a locked native default but omits it from the direct run request', async () => {
    writeDraft({ ...readDraft(), model: 'opus' })
    serve({
      providerStatus: PROVIDERS_MULTI,
      config: {
        defaultModels: { claude: 'native-sonnet', codex: 'gpt-5.6-codex' },
        modelsLocked: true,
      },
    })
    renderNewTask()
    await pillReady()

    const modelPill = document.querySelector('[data-slot="model-pill"]') as HTMLElement
    expect(modelPill.textContent).toContain('native-sonnet')
    expect(modelPill.textContent).not.toContain('opus')
    expect(modelPill.tagName).toBe('SPAN')
    expect(modelPill.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Runner' }))
    const runnerOptions = await screen.findAllByRole('menuitemradio')
    fireEvent.click(runnerOptions.find((option) => option.textContent?.includes('Codex')) as HTMLElement)
    await waitFor(() => expect(modelPill.textContent).toContain('gpt-5.6-codex'))

    fireEvent.change(textarea(), { target: { value: 'Use native settings' } })
    await startTask()
    expect(postedBody()).toEqual({
      task: 'Use native settings',
      workflow: 'quick-task',
      runner: 'codex',
    })
  })

  it('single-backend hosts omit `runner` when it matches the server default', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'no runner key' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
  })

  it('uses the active project default rather than the boot project health default', async () => {
    serve({ health: { ...HEALTH, defaultRunner: 'codex' }, config: { defaultRunner: 'claude' } })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'follow the project default' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).runner).toBeUndefined()
  })

  it('sends an explicit runner pick when boot health claims that runner is the default', async () => {
    serve({
      health: { ...HEALTH_MULTI, defaultRunner: 'codex' },
      config: { defaultRunner: 'claude' },
      providerStatus: PROVIDERS_MULTI,
    })
    renderNewTask()
    await pillReady()
    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]') as HTMLElement)
    const options = await screen.findAllByRole('menuitemradio')
    fireEvent.click(options.find((option) => option.textContent?.includes('codex')) as HTMLElement)
    fireEvent.change(textarea(), { target: { value: 'pin codex' } })
    await startTask()
    expect(postedBody()).toMatchObject({ runner: 'codex' })
  })

  it('defaults follow-up generation on, but posts and remembers an explicit opt-out', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    const toggle = document.querySelector(
      '[data-slot="generate-followups-toggle"]',
    ) as HTMLButtonElement
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(textarea(), { target: { value: 'No follow-up inbox items' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).generateFollowups).toBe(false)
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toMatchObject({
        lastGenerateFollowups: false,
      }),
    )
  })

  it('uses the remembered follow-up preference when the draft has no choice', async () => {
    serve({ uiState: { lastGenerateFollowups: false } })
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(
      document
        .querySelector('[data-slot="generate-followups-toggle"]')
        ?.getAttribute('aria-checked'),
    ).toBe('false')
  })
})
