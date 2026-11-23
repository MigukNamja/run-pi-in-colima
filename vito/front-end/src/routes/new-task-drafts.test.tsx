import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { installNewTaskHooks, requests, serve, renderNewTask, textarea, sourcePill, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('drafts and prefill', () => {
  it('text and picker choices survive an unmount/remount (navigation away and back)', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'half-written thought' } })
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector('[data-source-ref="fix-and-verify"]') as HTMLElement)
    await pillReady('fix-and-verify')
    first.unmount()

    renderNewTask()
    await pillReady('fix-and-verify')
    expect(textarea().value).toBe('half-written thought')
  })

  it('?skill=&ref= prefill: ref becomes the text, the skill is selected — beating the draft', async () => {
    serve()
    const first = renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'stale draft' } })
    first.unmount()

    renderNewTask('/new?skill=deploy&ref=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fissues%2F5&auto=1&key=whatever')
    await pillReady('deploy')
    expect(textarea().value).toBe('https://github.com/o/r/issues/5')
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
  })

  it('?todo= prefill: the entry id rides along to POST /api/v1/runs so the inbox entry is marked', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBe('t1')
  })

  it('a plain launch (no ?todo=) sends no todoId — the inbox is left alone', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'unrelated task' } })
    await startTask()

    expect((postedBody() as Record<string, unknown>).todoId).toBeUndefined()
  })

  it('carries todoId even when follow-up generation is switched off', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=ship%20it&todo=t1')
    await pillReady('deploy')
    await openOptions()
    fireEvent.click(
      document.querySelector('[data-slot="generate-followups-toggle"]') as HTMLElement,
    )
    await startTask()

    const body = postedBody() as Record<string, unknown>
    expect(body.todoId).toBe('t1')
    expect(body.generateFollowups).toBe(false)
  })

  it('submit spends the draft text', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.change(textarea(), { target: { value: 'send me' } })
    await startTask()
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())

    renderNewTask()
    expect(textarea().value).toBe('')
  })
})
