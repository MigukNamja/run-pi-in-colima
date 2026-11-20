import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { installNewTaskHooks, serve, renderNewTask, textarea, sourcePill, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('prompt templates on the new-task composer', () => {
  const ASSIGNED = [
    { id: 'assigned', label: 'Fix rules', text: 'Follow the fix rules.', skills: ['om-fix'] },
    { id: 'manual', label: 'Manual', text: 'Never auto.' },
  ]

  const templateTrigger = () => screen.getByRole('button', { name: 'Insert a prompt template' })
  const option = (id: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-option"][data-template="${id}"]`)

  const pickSource = async (ref: string) => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector(`[data-slot="source-option"][data-source-ref="${ref}"]`)!)
  }

  it('the trigger is icon-only here — the footer pill row is already full', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(templateTrigger().textContent).toBe('')
    expect(templateTrigger().querySelector('svg')).not.toBeNull()
  })

  it('inserts a template into the composer draft at the caret', async () => {
    serve()
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    fireEvent.click(templateTrigger())
    await waitFor(() => expect(option('add-tests')).not.toBeNull())
    fireEvent.click(option('add-tests')!)

    await waitFor(() =>
      expect(textarea().value).toBe('Ship it\n\nAlso add or update tests covering this change.'),
    )
  })

  it('picking a skill auto-applies the templates assigned to it into an empty composer', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))
  })

  it('switching to a skill with nothing assigned takes the auto-applied text back out', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await pickSource('deploy')
    await waitFor(() => expect(textarea().value).toBe(''))
  })

  it('NEVER overwrites a draft the user already typed', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'my own words' } })
    await pickSource('om-fix')

    await waitFor(() => expect(sourcePill().textContent).toContain('om-fix'))
    expect(textarea().value).toBe('my own words')
  })

  it('a workflow never auto-applies — assignment is a skill concept', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('fix-and-verify')
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    expect(textarea().value).toBe('')
  })

  it('the auto-applied text is what actually gets submitted', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await startTask()
    expect(postedBody()).toMatchObject({
      task: 'Follow the fix rules.',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
    })
  })
})
