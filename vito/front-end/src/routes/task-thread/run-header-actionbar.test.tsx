import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { RunStatus } from '@open-mercato/cezar-api-client'
import { type RunTab } from './run-header'
import { run, jsonResponse, stubFetch, renderHeader, actionBar, itemActions, buttonNames, tooltipOf, cleanupTooltip, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('the primary action follows the state (design 2026-11, Proposal 3)', () => {
  const git = (id: 'create-pr' | 'push', label: string) => ({ id, label, enabled: true }) as const

  it.each([
    ['queued', run('queued'), { primary: 'stop', secondary: null }],
    ['running', run('running'), { primary: 'stop', secondary: null }],
    ['waiting', run('waiting'), { primary: 'answer', secondary: 'stop' }],
    ['a closed, unanswered question', run('failed', { awaitingAnswerSince: '2026-07-14T13:00:00.000Z' }), { primary: 'answer', secondary: null }],
    ['review', run('review'), { primary: 'review', secondary: 'continue' }],
    ['done', run('done'), { primary: null, secondary: 'continue' }],
    ['failed', run('failed'), { primary: 'retry', secondary: null }],
    ['cancelled', run('cancelled'), { primary: null, secondary: 'continue' }],
    ['idle-closed', run('failed', { idleClosedAt: '2026-07-14T13:00:00.000Z' }), { primary: null, secondary: 'continue' }],
    ['failed with no session', run('failed', { steps: [step()] }), { primary: null, secondary: null }],
  ] as const)('%s', (_name, record, expected) => {
    const primary = primaryRunAction(record, { git: null, changesShowing: false })
    expect(primary?.kind ?? null).toBe(expected.primary)
    expect(secondaryRunAction(record, primary)?.kind ?? null).toBe(expected.secondary)
  })

  it('review: "Review changes" only while no Changes view shows; the git step takes over there', () => {
    expect(primaryRunAction(run('review'), { git: git('create-pr', 'Create PR'), changesShowing: false })).toEqual({ kind: 'review' })
    expect(primaryRunAction(run('review'), { git: git('create-pr', 'Create PR'), changesShowing: true })).toMatchObject({ kind: 'git' })
    expect(primaryRunAction(run('review'), { git: null, changesShowing: true })).toBeNull()
  })

  it('the git step outranks Open PR and Stop; Open PR only for an http link', () => {
    expect(primaryRunAction(run('running'), { git: git('push', 'Push'), changesShowing: false })).toMatchObject({ kind: 'git' })
    expect(primaryRunAction(run('done'), { git: null, prUrl: 'https://x.test/pull/1', changesShowing: false })).toEqual({ kind: 'open-pr', url: 'https://x.test/pull/1' })
    expect(primaryRunAction(run('done'), { git: null, prUrl: '#12', changesShowing: false })).toBeNull()
  })

  it('the git step never leaves the header: beside a state action it is the companion', () => {
    const push = git('push', 'Push')
    const answer = primaryRunAction(run('waiting'), { git: push, changesShowing: false })
    expect(answer).toEqual({ kind: 'answer' })
    expect(secondaryRunAction(run('waiting'), answer, push)).toEqual({ kind: 'git', action: push })
    const primary = primaryRunAction(run('done'), { git: push, changesShowing: false })
    expect(secondaryRunAction(run('done'), primary, push)).toEqual({ kind: 'continue' })
  })

  it('a worktree operation owns the task: no header action until it is resolved', () => {
    const gated = run('waiting', { worktreeLifecycle: { worktreeId: 'w', generation: 1, activeOperationId: 'op', phase: 'setup', state: 'needs_attention', needsAttention: true } })
    expect(primaryRunAction(gated, { git: git('push', 'Push'), changesShowing: false })).toBeNull()
    expect(secondaryRunAction(gated, null, git('push', 'Push'))).toBeNull()
  })

  it.each([
    ['review', run('review'), 'Review changes', 'Continue'],
    ['waiting', run('waiting'), 'Answer', 'Stop'],
    ['failed', run('failed'), 'Retry', null],
    ['running', run('running'), 'Stop', null],
    ['done', run('done'), null, 'Continue'],
  ] as const)('renders %s as one primary and one companion, with no icon-only task actions', (_name, record, primary, secondary) => {
    stubFetch()
    renderHeader(record)
    expect(primaryLabel()).toBe(primary)
    expect(secondaryLabel()).toBe(secondary)
    for (const name of ['Pin', 'Archive', 'Delete', 'Mark unread']) expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('"Review changes" opens the Changes view of the workspace on screen', () => {
    stubFetch()
    const workspace = bridge()
    publishTaskWorkspace(workspace)
    renderHeader(run('review'))
    fireEvent.click(primaryRow().getByRole('button', { name: 'Review changes' }))
    expect(workspace.openView).toHaveBeenCalledWith('changes')
  })

  it('"Answer" and "Continue" go to the composer the workspace shows', () => {
    stubFetch()
    const workspace = bridge()
    publishTaskWorkspace(workspace)
    renderHeader(run('waiting'))
    fireEvent.click(primaryRow().getByRole('button', { name: 'Answer' }))
    expect(workspace.focusComposer).toHaveBeenCalledTimes(1)
    cleanup()
    stubFetch()
    renderHeader(run('done'))
    fireEvent.click(primaryRow().getByRole('button', { name: 'Continue' }))
    expect(workspace.focusComposer).toHaveBeenCalledTimes(2)
  })

  it('"Answer" focuses the open question card, not the composer (#2297)', () => {
    stubFetch()
    const focusQuestion = vi.fn()
    const workspace = { ...bridge(), focusQuestion }
    publishTaskWorkspace(workspace)
    renderHeader(run('waiting'))
    fireEvent.click(primaryRow().getByRole('button', { name: 'Answer' }))
    expect(focusQuestion).toHaveBeenCalledTimes(1)
    expect(workspace.focusComposer).not.toHaveBeenCalled()
  })

  it('"Answer" outside a workspace deep-links to the question card (#2297)', () => {
    stubFetch()
    renderHeader(run('waiting'))
    fireEvent.click(primaryRow().getByRole('button', { name: 'Answer' }))
    expect(document.querySelector('[data-slot="hash-probe"]')?.textContent).toBe('#ask')
  })

  it('"Open PR" is the primary once the PR exists and nothing is left to push', async () => {
    stubFetch({
      '/api/v1/health': () => jsonResponse({ bootProject: 'acme', forge: { kind: 'github', available: true } }),
      '/api/v1/p/acme/github/ref-status?prs=1311': () =>
        jsonResponse({ available: true, issues: {}, recheckAfterMs: null, prs: { 1311: 'merged' }, conflicts: [] }),
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: 0 }),
    })
    const open = vi.fn()
    vi.stubGlobal('open', open)
    renderHeader(run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1', pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311' }))
    const button = await waitFor(() => primaryRow().getByRole('button', { name: 'Open PR' }))
    fireEvent.click(button)
    expect(open).toHaveBeenCalledWith('https://github.com/open-mercato/cezar/pull/1311', '_blank', 'noopener,noreferrer')
  })

  it('the primary row is desktop only; the ⋯ carries everything on a phone', () => {
    stubFetch()
    renderHeader(run('review'))
    const row = document.querySelector('[data-slot="run-primary-actions"]') as HTMLElement
    expect(row.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'md:flex']))
    expect(screen.getByRole('button', { name: 'More actions' }).className).not.toContain('md:hidden')
  })
})

describe('the ⋯ menu is the palette\'s command list', () => {
  it('lists the actions, the git steps and the task group under their headings, labels verbatim', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 4, ahead: 1 }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1', baseBranch: 'origin/main', finishedAt: '2026-07-14T13:00:00.000Z', seenAt: '2026-07-14T13:05:00.000Z' }))
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"] [data-action="create-pr"]')).not.toBeNull())
    const menu = await openMenu()
    const headings = [...document.querySelectorAll('[data-slot="run-actions-menu"] [data-slot="dropdown-menu-label"]')].map((el) => el.textContent)
    expect(headings).toEqual(['Actions', 'Git', 'Task'])
    expect(menuLabels(menu)).toEqual([
      'Mark unread', 'Pin', 'Rename…', 'Copy take-over command',
      'Create PR', 'Create draft PR', 'Update branch', 'Remove worktree…',
      'Archive', 'Delete…',
    ])
    expect(menu.getByRole('menuitem', { name: /Update branch/ }).getAttribute('data-action')).toBe('update-branch')
  })

  it('"Write to the agent" appears with its / shortcut once the workspace shows a composer', async () => {
    stubFetch()
    publishTaskWorkspace(bridge())
    renderHeader(run('done'))
    const menu = await openMenu()
    const row = menu.getByRole('menuitem', { name: /Write to the agent/ })
    expect(row.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent).toBe('/')
  })

  it('keeps an unavailable row, greyed out with its reason', async () => {
    stubFetch()
    renderHeader(run('running'))
    const menu = await openMenu()
    const archive = menu.getByRole('menuitem', { name: 'Archive' })
    expect(archive.getAttribute('data-disabled')).not.toBeNull()
    expect(detailOf(archive)).toBe('Stop the task first')
    expect(archive.getAttribute('title')).toBeNull()
    expect(document.getElementById(archive.getAttribute('aria-describedby')!)?.textContent).toBe('Stop the task first')
    expect(menu.getByRole('menuitem', { name: 'Delete…' }).getAttribute('data-disabled')).not.toBeNull()
  })

  it('Rename… opens the title\'s own editor', async () => {
    stubFetch()
    renderHeader(run('done'))
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Rename…' }))
    expect(await screen.findByLabelText('Task title')).not.toBeNull()
  })
})

describe('the takeover command lives behind "Copy take-over command"', () => {
  it('is no longer printed in the header; the menu shows and copies it, same text as before', async () => {
    stubFetch()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    renderHeader(run('failed', { runner: 'opencode', worktreePath: '/tmp/wt' }))
    expect(document.querySelector('[data-slot="resume-hint"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-header"]')?.textContent).not.toContain('opencode --session')
    const row = (await openMenu()).getByRole('menuitem', { name: 'Copy take-over command' })
    expect(detailOf(row)).toBe('cd /tmp/wt && opencode --session sess-1')
    fireEvent.click(row)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('cd /tmp/wt && opencode --session sess-1'))
    expect((await screen.findByRole('status')).textContent).toBe('Resume command copied')
  })

  it('an active run offers no takeover — the engine still owns the session', async () => {
    stubFetch()
    renderHeader(run('running'))
    expect((await openMenu()).queryByRole('menuitem', { name: 'Copy take-over command' })).toBeNull()
  })
})

describe('the status word (Proposal 7): open states only', () => {
  it.each([
    ['review', run('review'), 'Needs review'],
    ['waiting', run('waiting'), 'Asked'],
    ['a closed, unanswered question', run('failed', { awaitingAnswerSince: '2026-07-14T13:00:00.000Z' }), 'Asked'],
    ['parked on an expired login', run('waiting', { parked: { kind: 'auth', provider: 'claude', profileId: 'work', at: '2026-07-14T13:00:00.000Z' } }), 'Needs sign-in'],
    ['budget stop', run('waiting', { costUsd: 12, dispatch: { rootRunId: 'p', parentRunId: 'p', budgetUsd: 10, overBudget: true } }), 'Budget reached'],
    ['running, one step', run('running'), 'Running'],
    ['running, several steps', run('running', { steps: [step({ id: 'a', name: 'Plan', status: 'done' }), step({ id: 'b', name: 'Verify', status: 'running' })] }), 'Running · Verify'],
    ['monitoring', run('running', { activity: 'monitoring' }), 'Monitoring'],
    ['queued', run('queued'), 'Queued'],
    ['switching agent', run('queued', { fallbackEpisode: { pending: true } as ApiRun['fallbackEpisode'] }), 'Switching agent'],
    ['failed', run('failed'), 'Failed'],
    ['scheduled', run('failed', { autoResumeAt: '2026-07-14T14:00:00.000Z' }), 'Scheduled'],
    ['done', run('done'), null],
    ['cancelled', run('cancelled'), null],
    ['idle-closed', run('failed', { idleClosedAt: '2026-07-14T13:00:00.000Z' }), null],
  ] as const)('%s', (_name, record, label) => {
    expect(statusChipLabel(record)).toBe(label)
  })

  it('a done task reads calm: no pill, only a quiet word beside the dot', () => {
    stubFetch()
    renderHeader(run('done'))
    expect(document.querySelector('[data-slot="pill"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-status-dot"]')?.getAttribute('aria-label')).toBe('done')
    const words = [...document.querySelectorAll('[data-slot="run-status-word"]')]
    expect(words.map((word) => word.textContent)).toEqual(['Done', 'Done'])
    expect(words[0]?.className).toContain('text-muted-foreground')
    expect(words[0]?.closest('[data-slot="run-title-row"]')).not.toBeNull()
    expect(words[0]?.className).toContain('max-md:hidden')
    expect(words[1]?.closest('[data-slot="run-meta"]')).not.toBeNull()
    expect(words[1]?.className).toContain('md:hidden')
  })

  it('an idle-closed task reads "Done", the close only a neutral tooltip', () => {
    stubFetch()
    renderHeader(run('failed', { idleClosedAt: '2026-07-14T13:00:00.000Z' }))
    expect(document.querySelector('[data-slot="pill"]')).toBeNull()
    const words = [...document.querySelectorAll('[data-slot="run-status-word"]')]
    expect(words.map((word) => word.textContent)).toEqual(['Done', 'Done'])
    expect(words[0]?.getAttribute('title')).toContain('closed after inactivity')
    expect(document.body.textContent).not.toMatch(/\bIdle\b|closed · idle/i)
  })

  it.each([
    ['done', run('done'), 'Done'],
    ['cancelled', run('cancelled'), 'Cancelled'],
    ['idle-closed', run('failed', { idleClosedAt: '2026-07-14T13:00:00.000Z' }), 'Done'],
    ['an open state has its chip instead', run('review'), null],
    ['failed has its chip instead', run('failed'), null],
  ] as const)('closed status word: %s', (_name, record, word) => {
    expect(closedStatusWord(record)).toBe(word)
  })

  it('an open state wears its word beside the title, and again on the phone\'s chip line', () => {
    stubFetch()
    renderHeader(run('review'))
    const chips = [...document.querySelectorAll('[data-slot="pill"]')]
    expect(chips.map((chip) => chip.textContent)).toEqual(['Needs review', 'Needs review'])
    expect(chips[0]?.closest('[data-slot="run-title-row"]')).not.toBeNull()
    expect(chips[0]?.className).toContain('max-md:hidden')
    expect(chips[1]?.closest('[data-slot="run-meta"]')).not.toBeNull()
    expect(chips[1]?.className).toContain('md:hidden')
  })
})

describe('the Impact chip', () => {
  it('sits in the title row, so a folded header still shows it', async () => {
    stubFetch({
      '/api/v1/runs/r1/artifacts': () =>
        jsonResponse({ artifacts: [{ name: 'impact.html', size: 1, updatedAt: '2026-07-14T13:00:00.000Z' }] }),
    })
    renderHeader(run('done', { subject: { kind: 'pr', number: 12 } } as Partial<ApiRun>))
    const chip = await waitFor(() => {
      const found = document.querySelector('[data-slot="impact-chip"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(chip.closest('[data-slot="run-title-row"]')).not.toBeNull()
    expect(chip.closest('[data-slot="run-header-details"]')).toBeNull()
  })
})

describe('the phone ⋯ menu keeps Terminal (resume session)', () => {
  const stubPhone = (matches: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: matches && query === '(max-width: 767px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))

  it('lists it on a phone, where no Open in… button is drawn, and it resumes the session', async () => {
    const sent = stubFetch({
      '/api/v1/health': () => jsonResponse({ capabilities: { localHandoff: true } }),
    })
    stubPhone(true)
    renderHeader(run('done', { worktreePath: '/tmp/wt' }))
    const row = (await openMenu()).getByRole('menuitem', { name: 'Terminal (resume session)' })
    fireEvent.click(row)
    await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/open-in-cli'))).toBe(true))
  })

  it('leaves it to the Open in… button on desktop', async () => {
    stubFetch({
      '/api/v1/health': () => jsonResponse({ capabilities: { localHandoff: true } }),
    })
    stubPhone(false)
    renderHeader(run('done', { worktreePath: '/tmp/wt' }))
    expect((await openMenu()).queryByRole('menuitem', { name: 'Terminal (resume session)' })).toBeNull()
  })
})

describe('the workflow rail folds into "k of n done"', () => {
  it('a one-step workflow that ran clean is a tally on line 2, with no rail', () => {
    stubFetch()
    renderHeader(run('done'))
    expect(document.querySelector('[data-slot="step-tally"]')?.textContent).toBe('1 of 1 done')
    expect(document.querySelector('[data-slot="workflow-steps"]')).toBeNull()
  })

  it('keeps the rail, collapsed, for several steps — live progress stays visible', () => {
    stubFetch()
    renderHeader(run('running', { steps: [step({ id: 'a', name: 'Plan', status: 'done' }), step({ id: 'b', name: 'Verify', status: 'running' })] }))
    expect(document.querySelector('[data-slot="step-tally"]')?.textContent).toBe('1 of 2 done')
    const rail = document.querySelector('[data-slot="workflow-steps"]') as HTMLElement
    expect(rail.getAttribute('data-state')).toBe('closed')
    expect(rail.textContent).toContain('step 2 of 2')
    fireEvent.click(within(rail).getByRole('button'))
    expect(document.querySelector('[data-slot="step-rail"]')).not.toBeNull()
  })

  it.each([
    ['running', step({ status: 'running' })],
    ['failed', step({ status: 'failed' })],
  ] as const)('keeps the rail for a single %s step', (_name, only) => {
    stubFetch()
    renderHeader(run('running', { steps: [only] }))
    expect(document.querySelector('[data-slot="workflow-steps"]')).not.toBeNull()
  })
})

describe('the facts line', () => {
  it('the details row reads workflow · branch · diff · PR', () => {
    stubFetch()
    renderHeader(
      run('done', {
        branch: 'cez/r1',
        diffStat: { adds: 0, dels: 0, files: 0 },
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
      }),
    )
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const diff = meta.querySelector('[data-slot="diff-stat"]') as HTMLElement
    const pr = meta.querySelector('[data-slot="pr-chip"]') as HTMLElement
    expect(diff.compareDocumentPosition(pr) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('tokens, cost and the agent badge are not in the header at all — they sit under the composer (`RunUsage`)', () => {
    stubFetch()
    renderHeader(run('done', { costUsd: 12, inputTokens: 152, outputTokens: 37_300 }))
    expect(document.querySelector('[data-slot="run-meta"] [data-slot="run-usage"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-header"] [data-slot="agent-badge"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-header"]')?.textContent).not.toContain('$12')
  })

  it('tokens, cost and the agent badge sit once in the meta row, leaving the tabs line to navigation', () => {
    stubFetch()
    renderHeader(run('done', { costUsd: 12, inputTokens: 152, outputTokens: 37_300 }))
    expect(document.querySelector('[data-slot="run-tabs"] [data-slot="run-usage"]')).toBeNull()
    const usage = document.querySelectorAll('[data-slot="run-meta"] [data-slot="run-usage"]')
    expect(usage).toHaveLength(1)
    expect(usage[0]!.textContent).toContain('$12')
    expect(usage[0]!.querySelector('[data-slot="agent-badge"]')).not.toBeNull()
  })
})
