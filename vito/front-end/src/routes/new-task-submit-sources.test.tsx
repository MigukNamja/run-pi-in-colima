import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { writeDraft } from './new-task-draft'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, location, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('submit', () => {
  it('a SKILL source posts the one-step inline chain and persists lastTask, then navigates', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ createRun: { id: 'run-9' } })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    expect(postedBody()).toEqual({
      task: 'Fix the flaky worktree test',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
      autonomous: true,
      runner: 'pi',
    })
    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        lastTask: { source: 'skill', ref: 'om-fix' },
        recentSources: [{ source: 'skill', ref: 'om-fix' }],
        lastGenerateFollowups: true,
        skillUsage: { 'om-fix': 1 },
      }),
    )
  })

  it('a SKILL run with ui-state unavailable omits skillUsage rather than wiping the map', async () => {
    writeDraft({
      text: '', source: { source: 'skill', ref: 'om-fix' }, model: null, reasoningEffort: null,
      variants: 1, worktree: null, autonomous: null, generateFollowups: null, dispatch: null,
    })
    serve({ createRun: { id: 'run-9' }, uiStateStatus: 404 })
    renderNewTask()
    await pillReady('om-fix')
    fireEvent.change(textarea(), { target: { value: 'Fix the flaky worktree test' } })
    await startTask()

    await waitFor(() => expect(location()).toBe('/tasks/run-9'))
    const put = requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')
    expect(put?.body).not.toHaveProperty('skillUsage')
  })

  it('a FAILED skills fetch still starts the drafted workflow — never "Still loading"', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve({ skillsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify', runner: 'pi' })
    expect(screen.queryByText(/Still loading workflows and skills/)).toBeNull()
  })

  it('a FAILED catalog keeps the drafted skill instead of swapping in quick-task', async () => {
    draftSource({ source: 'skill', ref: 'om-fix' })
    serve({ skillsStatus: 404, workflowsStatus: 404 })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Fix it' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(false))
    await startTask()

    expect(postedBody()).toMatchObject({ task: 'Fix it', steps: [expect.objectContaining({ skill: 'om-fix' })] })
  })

  it('Start stays disabled while the catalog is still loading', async () => {
    serve({ workflowsStatus: 'pending' })
    renderNewTask()
    await waitFor(() => expect(textarea().disabled).toBe(false))
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })

    expect(screen.getByRole('button', { name: 'Start task' }).hasAttribute('disabled')).toBe(true)
  })

  it('a WORKFLOW source posts { workflow, task }', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'fix-and-verify', runner: 'pi' })
  })

  it('NO source posts the plain quick-task, records lastTask:null and no recency entry', async () => {
    serve({ createRun: { id: 'run-plain' } })
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    await startTask()

    expect(postedBody()).toEqual({ task: 'Ship it', workflow: 'quick-task', runner: 'pi' })
    await waitFor(() =>
      expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/ui-state')?.body).toEqual({
        lastTask: null,
        lastGenerateFollowups: true,
      }),
    )
  })

})
