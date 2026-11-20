import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { installNewTaskHooks, serve, renderNewTask, textarea, sourcePill, location, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('clearing the picked skill or workflow', () => {
  const clearButton = () => document.querySelector<HTMLButtonElement>('[data-slot="source-pill-clear"]')
  const openMenu = async () => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
  }
  const option = (kind: string, ref?: string) =>
    document.querySelector<HTMLElement>(
      ref === undefined
        ? `[data-slot="source-option"][data-source-kind="${kind}"]`
        : `[data-slot="source-option"][data-source-kind="${kind}"][data-source-ref="${ref}"]`,
    )

  it('the ✕ clears in one click, without opening the menu', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    expect(clearButton()?.getAttribute('aria-label')).toBe('Clear the skill om-fix')
    fireEvent.click(clearButton()!)

    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
    expect(screen.queryByPlaceholderText('search skills & workflows…')).toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Ship it plain' } })
    await startTask()
    expect(postedBody()).toEqual({ task: 'Ship it plain', workflow: 'quick-task', runner: 'pi' })
  })

  it('offers no ✕ while nothing is picked — there is nothing to clear', async () => {
    serve()
    renderNewTask()
    await pillReady()
    expect(clearButton()).toBeNull()
  })

  it('Backspace on the focused pill clears it, like a token in a tag field', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace' })
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('leaves the pill alone on ⌘/Ctrl+Backspace — that is a text gesture, not a picker one', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    fireEvent.keyDown(sourcePill(), { key: 'Backspace', metaKey: true })
    expect(sourcePill().getAttribute('data-source-kind')).toBe('skill')
  })

  it('picking the SELECTED row again clears it — for a skill and for a workflow', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    fireEvent.click(option('skill', 'om-fix')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))

    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    await openMenu()
    fireEvent.click(option('workflow', 'fix-and-verify')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('the "No skill" row clears the picker, and answers to a search for quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve()
    renderNewTask()
    await pillReady('om-fix')

    await openMenu()
    const input = screen.getByPlaceholderText('search skills & workflows…')
    fireEvent.change(input, { target: { value: 'quick' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.map((o) => o.getAttribute('data-source-kind'))).toEqual(['none'])
    })

    fireEvent.click(option('none')!)
    await waitFor(() => expect(sourcePill().getAttribute('data-source-kind')).toBe('none'))
  })

  it('a cleared pill stays cleared for the NEXT task, and the started one is not remembered', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-2' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix it with the skill' } })
    await startTask()
    await waitFor(() => expect(location()).toBe('/tasks/run-2'))

    cleanup()
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })
})
