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
    expect(screen.queryByRole('button', { name: 'Notes' })).toBeNull()
  })
})

describe('preview tab', () => {
  it("Preview is a deep-linkable tab in main's place — after Notes, opening nothing new in 5/6/7", () => {
    stubFetch()
    renderHeader(run('done'))
    const tabs = within(document.querySelector('[data-slot="run-tabs"]') as HTMLElement)
    expect(tabs.getByRole('link', { name: 'Preview' }).getAttribute('href')).toBe('/tasks/r1/preview')
    const names = tabs.getAllByRole('link').map((link) => link.textContent)
    expect(names).toEqual(['Chat', 'Changes', 'Commits', 'Files', 'Notes', 'Preview', 'Assets'])
    expect(tabs.getAllByRole('separator')).toHaveLength(2)
  })
})

/** A run id no other test has touched. The expand memory is a module-level map keyed by run id
 *  (the same shape `WorkflowSteps` keeps), so a test that toggles it must not poison the shared
 *  `r1` fixture every other test in this file renders. */
let detailsRunSeq = 0

const freshRunId = () => `details-r${++detailsRunSeq}`

describe('phone line 2 (#765, redesigned)', () => {
  it('"Show run details" reveals the workflow, branch, issue and Automation on a phone', () => {
    stubFetch()
    const id = freshRunId()
    renderHeader(
      run('done', {
        id,
        branch: 'cez/r1',
        referencedIssueUrl: 'https://github.com/open-mercato/cezar/issues/7',
        automation: { automationId: 'a1' } as ApiRun['automation'],
      }),
    )
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const toggle = screen.getByRole('button', { name: 'Show run details' })
    expect(toggle.className).toContain('md:hidden')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(meta)).toBe(true)
    expect(within(meta).getByText('quick-task').className).toContain('max-md:hidden')
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Hide run details' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(meta).getByText('quick-task').className ?? '').not.toContain('max-md:hidden')
    expect(within(meta).getByText('cez/r1').parentElement?.className).not.toContain('max-md:hidden')
    const issue = meta.querySelector('[data-slot="issue-chip"]') as HTMLElement
    expect(issue.closest('[class*="max-md:hidden"]')).toBeNull()
    expect(within(meta).getByText('Automation').className).not.toContain('max-md:hidden')
  })

  it('the step tally and the retry count show on phones too', () => {
    stubFetch()
    renderHeader(run('done', { id: freshRunId(), steps: [step({ status: 'done', iterations: 3 })] }))
    expect(document.querySelector('[data-slot="step-tally"]')?.className).not.toContain('max-md:hidden')
    const retries = document.querySelector('[data-slot="step-retries"]') as HTMLElement
    expect(retries.textContent).toBe('2 retries')
    expect(retries.className).not.toContain('hidden')
  })

  it('leads with the status word and keeps the diff, the PR and the cost; workflow and branch step aside', () => {
    stubFetch()
    renderHeader(
      run('review', {
        id: freshRunId(),
        branch: 'cez/r1',
        diffStat: { adds: 42, dels: 7, files: 3 },
        costUsd: 0.04,
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
      }),
    )
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    expect(meta.firstElementChild?.getAttribute('data-slot')).toBe('pill')
    expect(within(meta).getByText('quick-task').className).toContain('max-md:hidden')
    expect(within(meta).getByText('cez/r1').parentElement?.className).toContain('max-md:hidden')
    expect(meta.querySelector('[data-slot="diff-stat"]')?.className).not.toContain('max-md:hidden')
    expect(meta.querySelector('[data-slot="pr-chip"]')).not.toBeNull()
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
