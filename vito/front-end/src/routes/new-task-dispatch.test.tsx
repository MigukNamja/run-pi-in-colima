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
  const worktreeToggle = () =>
    document.querySelector('[data-slot="worktree-toggle"]') as HTMLButtonElement
  const autonomousToggle = () =>
    document.querySelector('[data-slot="autonomous-toggle"]') as HTMLButtonElement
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
    expect(worktreeToggle().getAttribute('aria-checked')).toBe('true')
    expect(worktreeToggle().title).toBe("Dispatch forks this task's commits — subtasks need a worktree")
    expect(autonomousToggle().getAttribute('aria-checked')).toBe('true')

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
    fireEvent.click(autonomousToggle())
    expect(autonomousToggle().getAttribute('aria-checked')).toBe('false')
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

    fireEvent.change(screen.getByLabelText('Max subtasks'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('In flight at once'), { target: { value: '2' } })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(hint()).not.toBeNull()
    expect(readDraft().dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })

    fireEvent.change(textarea(), { target: { value: 'Fan out the review' } })
    await startTask()
    expect((postedBody() as Record<string, unknown>).dispatch).toEqual({ maxSubtasks: 10, inFlight: 2 })
  })

  it('the dispatch settings offer pi as the only subtask runner, with the store as its models', async () => {
    const toggle = await readyWithDispatch()
    fireEvent.click(settingsTrigger()!)
    await waitFor(() => expect(settings()).not.toBeNull())

    const runner = screen.getByLabelText('Subtask runner') as HTMLSelectElement
    expect(Array.from(runner.options).map((o) => o.value)).toEqual(['', 'pi'])
    const model = () => screen.getByLabelText('Subtask model') as HTMLSelectElement
    await waitFor(() =>
      expect(Array.from(model().options).map((o) => o.value)).toEqual([
        '',
        ...MODELS.models.map((m) => m.id),
      ]),
    )

    fireEvent.change(model(), { target: { value: 'tensorx/qwen/qwen3.8-2.4t-a95b' } })
    expect(readDraft().dispatch).toEqual({ model: 'tensorx/qwen/qwen3.8-2.4t-a95b' })
    fireEvent.change(screen.getByLabelText('Budget per subtask'), { target: { value: '2.5' } })
    expect(readDraft().dispatch).toEqual({ model: 'tensorx/qwen/qwen3.8-2.4t-a95b', budgetUsd: 2.5 })

    fireEvent.change(runner, { target: { value: '' } })
    expect(readDraft().dispatch).toEqual({ budgetUsd: 2.5 })

    fireEvent.click(document.querySelector('[data-slot="dispatch-settings-switch"]')!)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(readDraft().dispatch).toBeNull()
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
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()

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
    expect(dispatchToggle()).toBeNull()
    expect(worktreeToggle().disabled).toBe(false)
    fireEvent.change(textarea(), { target: { value: 'Server says no' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('dispatch')
  })
})
