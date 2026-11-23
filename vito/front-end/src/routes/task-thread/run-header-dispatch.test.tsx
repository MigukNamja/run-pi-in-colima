import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunStatus } from '@open-mercato/cezar-api-client'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

/**
 * Provenance in the thread header (spec `.ai/specs/2026-09-10-dispatch.md`): a dispatched task
 * links back to the task that ordered it, and a task that dispatched work names what it started.
 * Both are read from the run list this page already holds, so neither costs a request.
 */
describe('dispatch lines', () => {
  const parentLine = () => document.querySelector('[data-slot="dispatch-parent-line"]')
  const parentLink = () => document.querySelector('[data-slot="dispatch-parent"]')
  const childrenLine = () => document.querySelector('[data-slot="dispatch-children"]')
  const childLinks = () => [...document.querySelectorAll('[data-slot="dispatch-child"]')]

  it('says nothing at all for a plain task', async () => {
    stubFetch()
    renderHeader(run('done'))
    await waitFor(() => expect(document.querySelector('[data-slot="run-primary-actions"]')).not.toBeNull())
    expect(parentLine()).toBeNull()
    expect(childrenLine()).toBeNull()
  })

  it('links a child back to its parent, titled from the run list', async () => {
    stubFetch({
      '/api/v1/runs': () =>
        jsonResponse([run('done', { id: 'p1', title: 'Ship the release', titleSummary: 'Ship the release' })]),
    })
    renderHeader(run('running', { id: 'c1', dispatch: { rootRunId: 'p1', parentRunId: 'p1' } }))
    await waitFor(() => expect(parentLink()?.textContent).toContain('Ship the release'))
    expect(parentLine()?.textContent).toContain('Dispatched by')
    expect(parentLink()?.getAttribute('href')).toBe('/tasks/p1')
  })

  it('falls back to the parent’s id when the list does not carry it', async () => {
    stubFetch()
    renderHeader(run('running', { id: 'c1', dispatch: { rootRunId: 'gone', parentRunId: 'gone' } }))
    await waitFor(() => expect(parentLink()).not.toBeNull())
    expect(parentLink()?.textContent).toContain('gone')
  })

  it('names the subtasks a parent dispatched, each linking into its own thread', async () => {
    stubFetch({
      '/api/v1/runs': () =>
        jsonResponse([
          run('done', { id: 'k1', titleSummary: 'Review PR #1', dispatch: { rootRunId: 'r1', parentRunId: 'r1' } }),
          run('running', { id: 'k2', titleSummary: 'Review PR #2', dispatch: { rootRunId: 'r1', parentRunId: 'r1' } }),
          run('done', { id: 'other', titleSummary: 'Unrelated' }),
        ]),
    })
    renderHeader(run('running', { id: 'r1', dispatch: { rootRunId: 'r1' } }))
    await waitFor(() => expect(childLinks()).toHaveLength(2))
    expect(childrenLine()?.textContent).toContain('Subtasks')
    expect(childLinks().map((a) => a.getAttribute('href'))).toEqual(['/tasks/k1', '/tasks/k2'])
  })

  /**
   * A gauntlet parent dispatches a hundred children and the wrapped list owned the whole
   * viewport. Each id below is its own parent run, because the open/closed choice lives in a
   * module-level map keyed by run id (same shape as the phone meta disclosure) and would
   * otherwise leak from one test into the next.
   */
  const toggle = () => document.querySelector('[data-slot="dispatch-children-toggle"]') as HTMLElement
  const childList = () => document.querySelector('[data-slot="dispatch-children-list"]')
  const kids = (parentId: string, count: number, status: RunStatus = 'running') =>
    Array.from({ length: count }, (_, index) =>
      run(status, {
        id: `${parentId}-k${index}`,
        titleSummary: `Subtask ${index}`,
        dispatch: { rootRunId: parentId, parentRunId: parentId },
      }),
    )

  it('keeps a handful of subtasks open, in a bounded scroller rather than an unbounded list', async () => {
    stubFetch({ '/api/v1/runs': () => jsonResponse(kids('few', 3)) })
    renderHeader(run('running', { id: 'few', dispatch: { rootRunId: 'few' } }))
    await waitFor(() => expect(childLinks()).toHaveLength(3))
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(childList()?.className).toContain('max-h-28')
    expect(childList()?.className).toContain('overflow-y-auto')
  })

  it('starts a large fan-out collapsed, and says how it is going without opening it', async () => {
    stubFetch({
      '/api/v1/runs': () =>
        jsonResponse([
          ...kids('many', 8, 'done'),
          ...kids('many-run', 2),
          run('waiting', { id: 'many-ask', titleSummary: 'Asks', dispatch: { rootRunId: 'many', parentRunId: 'many' } }),
        ]),
    })
    renderHeader(run('running', { id: 'many', dispatch: { rootRunId: 'many' } }))
    await waitFor(() => expect(toggle()).not.toBeNull())
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(childLinks()).toHaveLength(0)
    expect(childList()).toBeNull()
    const summary = toggle().textContent ?? ''
    expect(summary).toContain('9')
    expect(summary.indexOf('needs you')).toBeGreaterThan(-1)
    expect(summary.indexOf('needs you')).toBeLessThan(summary.indexOf('done'))
    expect(summary).toContain('8')
  })

  it('opens a collapsed fan-out on click, and closes it again', async () => {
    stubFetch({ '/api/v1/runs': () => jsonResponse(kids('big', 6)) })
    renderHeader(run('running', { id: 'big', dispatch: { rootRunId: 'big' } }))
    await waitFor(() => expect(toggle()).not.toBeNull())
    expect(childLinks()).toHaveLength(0)

    fireEvent.click(toggle())
    await waitFor(() => expect(childLinks()).toHaveLength(6))
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(toggle().getAttribute('aria-controls')).toBe(childList()?.getAttribute('id'))

    fireEvent.click(toggle())
    await waitFor(() => expect(childLinks()).toHaveLength(0))
  })

  it('wears no rank chip', async () => {
    stubFetch()
    renderHeader(run('running', { dispatch: { rootRunId: 'r1' } }))
    await waitFor(() => expect(document.querySelector('[data-slot="run-primary-actions"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="unit-role"]')).toBeNull()
  })
})
