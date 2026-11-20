import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { run, stubFetch, renderHeader, actionBar, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('notes tab', () => {
  it('Notes is a tab, deep-linkable like the others — no longer a toggle in the action row', () => {
    stubFetch()
    renderHeader(run('done'))
    const tabs = within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement)
    expect(tabs.getByRole('link', { name: 'Notes' }).getAttribute('href')).toBe('/tasks/r1/notes')
    expect(actionBar().queryByRole('button', { name: 'Notes' })).toBeNull()
  })
})

describe('preview tab', () => {
  it('Preview is a deep-linkable tab, after Notes', () => {
    stubFetch()
    renderHeader(run('done'))
    const tabs = within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement)
    expect(tabs.getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/tasks/r1/preview')
    const names = tabs.getAllByRole('link').map((link) => link.textContent)
    expect(names.indexOf('Preview')).toBe(names.indexOf('Notes') + 1)
  })
})

/** A run id no other test has touched. The expand memory is a module-level map keyed by run id
 *  (the same shape `WorkflowSteps` keeps), so a test that toggles it must not poison the shared
 *  `r1` fixture every other test in this file renders. */
let detailsRunSeq = 0
const freshRunId = () => `details-r${++detailsRunSeq}`

describe('dense run details (#765)', () => {
  it('collapses the meta row at phone width, and leaves the desktop header as it was', () => {
    stubFetch()
    renderHeader(
      run('done', {
        id: freshRunId(),
        branch: 'cez/r1',
        diffStat: { adds: 42, dels: 7, files: 3 },
        costUsd: 0.04,
      }),
    )

    const details = document.querySelector('[data-slot="run-details"]') as HTMLElement
    const toggle = screen.getByRole('button', { name: 'Show run details' })
    expect(details.className).toContain('hidden')
    expect(details.className).toContain('md:block')
    expect(toggle.className).toContain('md:hidden')
    expect(details.id).not.toBe('')
    expect(toggle.getAttribute('aria-controls')).toBe(details.id)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)

    expect(details.className).not.toContain('hidden')
    expect(screen.getByRole('button', { name: 'Hide run details' }).getAttribute('aria-expanded')).toBe('true')
    expect(details.textContent).toContain('cez/r1')
    expect(details.textContent).toContain('IN 24.6k · OUT 2.4k')
  })

  it('remembers the expand for that run across a tab switch, and does not leak it to another run', () => {
    stubFetch()
    const id = freshRunId()
    const first = renderHeader(run('done', { id }))
    fireEvent.click(screen.getByRole('button', { name: 'Show run details' }))
    first.unmount()

    const second = renderHeader(run('done', { id }))
    expect(screen.queryByRole('button', { name: 'Hide run details' })).not.toBeNull()
    second.unmount()

    renderHeader(run('done', { id: freshRunId() }))
    expect(screen.queryByRole('button', { name: 'Show run details' })).not.toBeNull()
  })

  it('keeps the monitoring schedule out of the disclosure — a self-resuming run is status', () => {
    stubFetch()
    renderHeader(
      run('running', {
        id: freshRunId(),
        activity: 'monitoring',
        monitoringWakeAt: '2026-07-25T10:15:00.000Z',
      }),
    )

    const schedule = document.querySelector('[data-slot="monitoring-schedule"]')
    const details = document.querySelector('[data-slot="run-details"]') as HTMLElement
    expect(schedule).not.toBeNull()
    expect(details.contains(schedule)).toBe(false)
  })

  it('drops the plan mirror at phone width — the dock it mirrors is already on screen there', () => {
    stubFetch()
    renderHeader(run('running', { id: freshRunId() }), undefined, { done: 1, total: 3 })

    const mirror = document.querySelector('[data-slot="plan-mirror"]') as HTMLElement
    expect(mirror.textContent).toBe('Plan 1/3')
    expect(mirror.className).toContain('hidden')
    expect(mirror.className).toContain('md:inline')
  })
})
