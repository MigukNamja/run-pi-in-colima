import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type {
  HealthResponse,
} from '@open-mercato/cezar-api-client'
import { readDraft } from './new-task-draft'
import { HEALTH, MODELS } from './new-task-test-fixtures'
import { installNewTaskHooks, serve, renderNewTask, textarea, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('the Dispatch toggle', () => {
  const HEALTH_DISPATCH: HealthResponse = {
    ...HEALTH,
    capabilities: { ...HEALTH.capabilities, dispatch: true },
  }
  const dispatchToggle = () =>
    document.querySelector('[data-slot="dispatch-toggle"]') as HTMLButtonElement | null
  const worktreeToggle = () => isolationPill()!
  const autonomousToggle = () => modePill()!
  const note = () => document.querySelector('[data-slot="run-mode-note"]')?.textContent
  const hint = () => document.querySelector('[data-slot="dispatch-hint"]')
  const settings = () => document.querySelector('[data-slot="dispatch-settings"]')
  /** The desktop split pill's chevron — the settings route a mouse actually has. */
  const settingsTrigger = () =>
    document.querySelector('[data-slot="dispatch-settings-trigger"]') as HTMLButtonElement | null

  /** Render with dispatch on the server and wait for the icon to be there. */
  async function readyWithDispatch(overrides: Parameters<typeof serve>[0] = {}) {
    serve({ health: HEALTH_DISPATCH, ...overrides })
    renderNewTask()
    await pillReady()
    await openOptions()
    await waitFor(() => expect(dispatchToggle()).not.toBeNull())
    return dispatchToggle()!
  }

  /** Hold the icon past the long-press delay. Fake timers only for the hold itself — the
   *  rest of the harness (`waitFor`, react-query) runs on real ones. */
  function longPress(target: HTMLElement) {
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(target, { button: 0, clientX: 5, clientY: 5 })
      act(() => vi.advanceTimersByTime(500))
    } finally {
      vi.useRealTimers()
    }
    fireEvent.pointerUp(target)
    fireEvent.click(target)
  }

  it('is hidden while the server has dispatch off, and sends nothing', async () => {
    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(dispatchToggle()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('renders off by default when the capability is on; off sends no dispatch key', async () => {
    const toggle = await readyWithDispatch()
    expect(toggle.getAttribute('role')).toBe('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Dispatch')
    expect(hint()).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Still a plain run' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })

  it('a tap turns it on: hint, forced worktree, autonomous by default, and the bare `{}` on the wire', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    expect(hint()?.textContent).toContain('Dispatch is on.')
    expect(hint()?.textContent).toContain('Long-press the icon for limits.')
    expect(note()).toBe('Runs on its own and fans work out to subtasks — it will not pause for you.')

    expect(worktreeToggle().disabled).toBe(true)
    expect(worktreeToggle().textContent).toContain('worktree')
    expect(worktreeToggle().title).toBe("Dispatch forks this task's commits — subtasks need a worktree")
    expect(autonomousToggle().textContent).toContain('autonomous')

    fireEvent.change(textarea(), { target: { value: 'Review every open PR' } })
    await startTask()
    const body = postedBody() as Record<string, unknown>
    expect(body.dispatch).toEqual({})
    expect(body).not.toHaveProperty('worktree')
    expect(body.autonomous).toBe(true)
  })

  it('an explicit Autonomous off survives dispatch, and the note says so', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(toggle)
    await pickPill('mode-pill', 'supervised')
    expect(autonomousToggle().textContent).toContain('supervised')
    expect(note()).toBe('Fans work out to subtasks in isolated worktrees.')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(hint()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    expect(note()).toBe('Runs in an isolated worktree — review everything before it lands.')
  })

  it('on desktop the chevron opens the settings without toggling; limits set there turn it on and ride the body', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    await pickSelect('Max subtasks', '10')
    await pickSelect('In flight at once', '2')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(hint()).not.toBeNull()
    expect(readDraft().dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })

    fireEvent.change(textarea(), { target: { value: 'Fan out the review' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })
  })

  it('the settings offer the host runners and the model catalog of the chosen subtask runner', async () => {
    const toggle = await readyWithDispatch({ health: { ...HEALTH_DISPATCH, checks: HEALTH_MULTI.checks }, providerStatus: PROVIDERS_MULTI })
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    expect(document.querySelector('select[data-slot="dispatch-runner"]')).toBeNull()
    expect(await selectOptions('Subtask runner')).toEqual(['same as parent', 'claude', 'codex'])
    expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'opus', 'sonnet'])

    await pickSelect('Subtask model', 'sonnet')
    expect(readDraft().dispatch).toEqual({ model: 'sonnet' })
    await pickSelect('Subtask runner', 'codex')
    expect(readDraft().dispatch).toEqual({ runner: 'codex' })
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'gpt-future']))
    await pickSelect('Subtask model', 'gpt-future')
    expect(readDraft().dispatch).toEqual({ runner: 'codex', model: 'gpt-future' })
    fireEvent.change(screen.getByLabelText('Budget per subtask'), { target: { value: '2.5' } })
    expect(readDraft().dispatch).toEqual({ runner: 'codex', model: 'gpt-future', budgetUsd: 2.5 })

    await pickSelect('Subtask runner', 'same as parent')
    expect(readDraft().dispatch).toEqual({ budgetUsd: 2.5 })
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'opus', 'sonnet']))

    fireEvent.click(document.querySelector('[data-slot="dispatch-settings-switch"]')!)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(readDraft().dispatch).toBeNull()
  })

  it("a Codex subtask under a Claude parent can pin a Codex model, and it rides the body", async () => {
    await readyWithDispatch({ health: { ...HEALTH_DISPATCH, checks: HEALTH_MULTI.checks }, providerStatus: PROVIDERS_MULTI })
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    await pickSelect('Subtask runner', 'codex')
    await waitFor(async () => expect(await selectOptions('Subtask model')).toEqual(['same as parent', 'gpt-future']))
    await pickSelect('Subtask model', 'gpt-future')

    fireEvent.change(textarea(), { target: { value: 'Fan this out to codex' } })
    await startTask()
    const body = postedBody() as Record<string, unknown>
    expect(body.dispatch).toEqual({ runner: 'codex', model: 'gpt-future' })
    expect(body).not.toHaveProperty('model')
  })

  it('the keyboard reaches the settings with ArrowDown', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.keyDown(toggle, { key: 'ArrowDown' })
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('on a phone the settings are a bottom sheet, not a popover', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query !== '(min-width: 768px)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
      })),
    )
    const toggle = await readyWithDispatch()
    expect(settingsTrigger()).toBeNull()
    longPress(toggle)
    await waitFor(() => expect(settings()).not.toBeNull())
    expect(settings()?.getAttribute('data-slot')).toBe('dispatch-settings')
    expect(document.querySelector('[data-slot="sheet-overlay"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="popover-content"] [data-slot="dispatch-settings"]')).toBeNull()

    expect(settings()?.className).toContain('pt-16')
  })

  it('survives a remount through the draft, and is dropped when the server no longer offers it', async () => {
    const first = await readyWithDispatch()
    fireEvent.click(first)
    expect(readDraft().dispatch).toEqual({})
    cleanup()

    serve()
    renderNewTask()
    await pillReady()
    await openOptions()
    expect(dispatchToggle()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    fireEvent.change(textarea(), { target: { value: 'Server says no' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })
})
