import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('monitoring schedule', () => {
  it('shows the exact persisted deadline in a time element', () => {
    stubFetch()
    renderHeader(run('running', { activity: 'monitoring', monitoringWakeAt: '2026-07-25T10:15:00.000Z' }))
    const time = screen.getByText(/2026/).closest('time')
    expect(time?.getAttribute('datetime')).toBe('2026-07-25T10:15:00.000Z')
    expect(screen.getByText(/Next automatic check/)).not.toBeNull()
  })

  it('shows parked copy for absent or malformed deadlines', () => {
    stubFetch()
    renderHeader(run('running', { activity: 'monitoring', monitoringWakeAt: 'not-a-date' }))
    expect(screen.getByText('Parked — no automatic check scheduled')).not.toBeNull()
    expect(screen.queryByText(/Invalid Date/)).toBeNull()
  })

  it('distinguishes a capped monitoring epoch from an ordinary parked session', () => {
    stubFetch()
    renderHeader(run('running', { activity: 'monitoring', monitoringWakeCapReached: true }))
    expect(screen.getByText('Automatic checks paused — 40/40 reached')).not.toBeNull()
    expect(screen.queryByText('Parked — no automatic check scheduled')).toBeNull()
  })
})

describe('editable title (#389)', () => {
  it('pencil flips the h1 into an input; Enter PATCHes the trimmed title exactly once', async () => {
    const sent = stubFetch()
    renderHeader(run('waiting'))

    fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
    const input = screen.getByLabelText('Task title') as HTMLInputElement
    expect(input.value).toBe('Do the thing')

    fireEvent.change(input, { target: { value: '  New name  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)

    await waitFor(() => {
      expect(sent.filter((r) => r.method === 'PATCH')).toHaveLength(1)
    })
    expect(sent.find((r) => r.method === 'PATCH')).toMatchObject({
      path: '/api/v1/runs/r1',
      body: { title: 'New name' },
    })
    expect(screen.getByRole('heading', { level: 1 })).not.toBeNull()
  })

  it('blur commits like Enter', async () => {
    const sent = stubFetch()
    renderHeader(run('done'))
    fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
    const input = screen.getByLabelText('Task title')
    fireEvent.change(input, { target: { value: 'Renamed on blur' } })
    fireEvent.blur(input)
    await waitFor(() => {
      expect(sent.find((r) => r.method === 'PATCH')?.body).toEqual({ title: 'Renamed on blur' })
    })
  })

  it('Escape abandons the draft — no PATCH, the old title stays', () => {
    const sent = stubFetch()
    renderHeader(run('waiting'))
    fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
    const input = screen.getByLabelText('Task title')
    fireEvent.change(input, { target: { value: 'Never sent' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Do the thing')
    expect(sent.some((r) => r.method === 'PATCH')).toBe(false)
  })

  /** #939 — this editor commits on blur, but a route change unmounts it without one, so a
   *  half-typed rename is exactly the kind of text that used to vanish. */
  it('re-opens holding a half-typed rename that was never committed', async () => {
    stubFetch({
      '/api/v1/runs/r1/drafts': () =>
        jsonResponse({
          surfaces: {
            title: { text: 'Half a new na', images: [], updatedAt: '2026-08-30T00:00:00.000Z' },
          },
        }),
    })
    renderHeader(run('waiting'))

    const input = (await screen.findByLabelText('Task title')) as HTMLInputElement
    expect(input.value).toBe('Half a new na')
  })

  it('a restored rename is not applied by the next stray click — only by Enter', async () => {
    const sent = stubFetch({
      '/api/v1/runs/r1/drafts': () =>
        jsonResponse({
          surfaces: {
            title: { text: 'Half a new na', images: [], updatedAt: '2026-08-30T00:00:00.000Z' },
          },
        }),
    })
    renderHeader(run('waiting'))
    const input = (await screen.findByLabelText('Task title')) as HTMLInputElement

    fireEvent.blur(input)
    expect(sent.some((r) => r.method === 'PATCH')).toBe(false)
    expect((screen.getByLabelText('Task title') as HTMLInputElement).value).toBe('Half a new na')

    fireEvent.change(input, { target: { value: 'Half a new name' } })
    fireEvent.blur(input)
    await waitFor(() =>
      expect(sent.find((r) => r.method === 'PATCH')?.body).toEqual({ title: 'Half a new name' }),
    )
  })

  it('typing a rename writes it to the draft store, and committing clears it', async () => {
    const sent = stubFetch()
    renderHeader(run('waiting'))

    fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
    const input = screen.getByLabelText('Task title')
    fireEvent.change(input, { target: { value: 'A better name' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(sent.find((r) => r.method === 'PUT' && r.path === '/api/v1/runs/r1/drafts/title')).toMatchObject(
        { body: { text: '', images: [] } },
      ),
    )
  })

  it('Escape clears the stored rename too — the user resolved it', async () => {
    const sent = stubFetch()
    renderHeader(run('waiting'))

    fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Never mind' } })
    fireEvent.keyDown(screen.getByLabelText('Task title'), { key: 'Escape' })

    await waitFor(() =>
      expect(sent.find((r) => r.method === 'PUT' && r.path === '/api/v1/runs/r1/drafts/title')).toMatchObject(
        { body: { text: '', images: [] } },
      ),
    )
    expect(sent.some((r) => r.method === 'PATCH')).toBe(false)
  })

  it('an unchanged or emptied draft is not worth a request', () => {
    const sent = stubFetch()
    renderHeader(run('waiting'))
    for (const value of ['Do the thing', '   ']) {
      fireEvent.click(screen.getByRole('button', { name: 'Rename task' }))
      const input = screen.getByLabelText('Task title')
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    expect(sent.some((r) => r.method === 'PATCH')).toBe(false)
  })
})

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

  it('the git step is the title row\'s primary action, in the primary colour', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: 1 }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
      '/api/v1/repo': () => jsonResponse({ info: { remote: 'git@github.com:open-mercato/cezar.git' } }),
    })
    renderHeader(
      run('done', {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
      }),
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="git-button"] [data-action="push"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(button.closest('[data-slot="run-primary-actions"]')).not.toBeNull()
    expect(button.getAttribute('data-variant')).toBe('primary')
    expect(secondaryLabel()).toBe('Continue')
    expect(button.closest('[data-slot="run-meta"]')).toBeNull()
  })

  it.each([
    ['conflicting', { prs: { 1311: 'ready' }, conflicts: [1311] }, 'Resolve conflicts', resolveConflictsPrompt(1311)],
    ['failing CI', { prs: { 1311: 'checks-failing' }, conflicts: [] }, 'Fix errors', fixChecksPrompt(1311)],
  ] as const)('a %s PR turns the git button into its fix, sent to the task’s own agent', async (_name, forge, label, prompt) => {
    const sent = stubFetch({
      '/api/v1/health': () => jsonResponse({ bootProject: 'acme', forge: { kind: 'github', available: true } }),
      '/api/v1/p/acme/github/ref-status?prs=1311': () =>
        jsonResponse({ available: true, issues: {}, recheckAfterMs: null, ...forge }),
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: 0 }),
    })
    renderHeader(
      run('running', {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
      }),
    )
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="git-button"] button') as HTMLButtonElement | null
      expect(el?.textContent).toBe(label)
      return el!
    })
    fireEvent.click(button)
    const message = await waitFor(() => {
      const found = sent.find((r) => r.method === 'POST' && r.path.endsWith('/messages'))
      if (!found) throw new Error('nothing was sent')
      return found
    })
    expect(message.body).toMatchObject({ text: prompt })
  })

  it('no PR yet but behind: Create PR stays the button, Update branch is under its chevron', async () => {
    const sent = stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 4, ahead: 1 }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('waiting', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1', baseBranch: 'origin/main' }))
    await waitFor(() =>
      expect((document.querySelector('[data-slot="git-button"] [data-action="create-pr"]') as HTMLButtonElement | null)?.disabled).toBe(false),
    )
    fireEvent.pointerDown(document.querySelector('[data-slot="git-button"] [aria-label="More ways to create pr"]')!)
    const menu = await screen.findByRole('menu')
    fireEvent.click(menu.querySelector('[data-action="update-branch"]')!)
    const message = await waitFor(() => {
      const found = sent.find((r) => r.method === 'POST' && r.path.endsWith('/messages'))
      if (!found) throw new Error('nothing was sent')
      return found
    })
    expect(message.body).toMatchObject({ text: 'Update branch from main' })
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"] button')?.textContent).toBe('Updating branch…'))
  })

  it('every git step says just its name to the agent — no cezar playbook in the thread', () => {
    expect(createPrPrompt(false)).toBe('Create PR')
    expect(createPrPrompt(true)).toBe('Create draft PR')
    expect(updateBranchPrompt()).toBe('Update branch')
    expect(createPrPrompt(false, 'origin/main')).toBe('Create PR against main')
    expect(createPrPrompt(true, 'cez/1a2b3c4d')).toBe('Create draft PR against cez/1a2b3c4d')
    expect(updateBranchPrompt('origin/release/2.x')).toBe('Update branch from release/2.x')
    expect(createPrPrompt(false, '0a1b2c3d4e5f')).toBe('Create PR')
    expect(commitPrompt(false)).toBe('Commit')
    expect(commitPrompt(true)).toBe('Commit and push')
    expect(pushPrompt()).toBe('Push')
    expect(resolveConflictsPrompt(1311)).toBe('Resolve conflicts in PR 1311')
    expect(fixChecksPrompt(1311)).toBe('Fix failing checks in PR 1311')
    expect(fixChecksPrompt()).toBe('Fix failing checks')
  })

  describe('the agent runs the git step itself; the server only stands in without one', () => {
    const textSent = (sent: SentRequest[], text: string) =>
      sent.find((r) => r.method === 'POST' && (r.body as { text?: string } | undefined)?.text === text)
    const prRun = (status: RunStatus, extra: Partial<ApiRun> = {}) =>
      run(status, {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
        ...extra,
      })
    const unpushed = (extra: Record<string, () => Response> = {}) =>
      stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: 2, behind: 0, ahead: 2 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/repo': () => jsonResponse({ info: { remote: 'git@github.com:open-mercato/cezar.git' } }),
        ...extra,
      })
    async function enabled(action: string) {
      return waitFor(() => {
        const el = document.querySelector(`[data-slot="git-button"] [data-action="${action}"]`) as HTMLButtonElement | null
        expect(el?.disabled).toBe(false)
        expect(el?.getAttribute('aria-disabled')).toBeNull()
        return el!
      })
    }

    it('Push: the agent is asked to push — cezar does not push itself', async () => {
      const sent = unpushed()
      renderHeader(prRun('waiting'))
      fireEvent.click(await enabled('push'))
      await waitFor(() => {
        if (!textSent(sent, pushPrompt())) throw new Error('the agent was not asked')
      })
      expect(sent.some((r) => r.path.endsWith('/git/push'))).toBe(false)
      await waitFor(() => expect(gitButtonText()).toBe('Pushing…'))
      expect(screen.queryByText(/Sent to the task|Task reopened/)).toBeNull()
    })

    it('Push works mid-turn too: the agent takes it after the turn it is on', async () => {
      unpushed()
      renderHeader(prRun('running'))
      expect((await enabled('push')).disabled).toBe(false)
    })

    it('Create PR on a "needs you" session: the agent gets just "Create PR"', async () => {
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 0, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
      })
      renderHeader(run('waiting', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1', baseBranch: 'origin/main' }))
      fireEvent.click(await enabled('create-pr'))
      await waitFor(() => {
        if (!textSent(sent, 'Create PR against main')) throw new Error('the agent was not asked')
      })
      expect(sent.some((r) => r.path.endsWith('/pr'))).toBe(false)
    })

    it('Commit and push: the agent commits with its own message — no commit dialog', async () => {
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 3, unpushed: 0, behind: 0, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/repo': () => jsonResponse({ info: { remote: 'git@github.com:open-mercato/cezar.git' } }),
      })
      renderHeader(prRun('waiting'))
      fireEvent.click(await enabled('commit-push'))
      await waitFor(() => {
        if (!textSent(sent, commitPrompt(true))) throw new Error('the agent was not asked')
      })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(sent.some((r) => r.path.endsWith('/git/commit'))).toBe(false)
    })

    it('no agent session to reach: Push falls back to cezar pushing', async () => {
      const sent = unpushed({
        '/api/v1/runs/r1/git/push': () =>
          jsonResponse({ pushed: true, branch: 'cez/r1', remote: 'origin', upstreamSet: false }),
      })
      renderHeader(prRun('done', { steps: [step()] }))
      fireEvent.click(await enabled('push'))
      await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/git/push'))).toBe(true))
      expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toBe(false)
    })

    it('no agent session to reach: Commit and push falls back to the commit dialog — nothing sent to an agent', async () => {
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 3, unpushed: 0, behind: 0, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/repo': () => jsonResponse({ info: { remote: 'git@github.com:open-mercato/cezar.git' } }),
      })
      renderHeader(prRun('done', { steps: [step()] }))
      fireEvent.click(await enabled('commit-push'))
      await waitFor(() => expect(document.querySelector('[data-slot="commit-message"]')).not.toBeNull())
      expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toBe(false)
      expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/continue'))).toBe(false)
    })

    it('one in-flight step per task, shared by every surface: a step sent from one blocks the other', async () => {
      const sent = unpushed()
      const client = createQueryClient()
      const surface = (
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Routes>
            <Route path="/tasks/:id" element={<RunHeader run={prRun('waiting')} />} />
          </Routes>
        </MemoryRouter>
      )
      render(
        <QueryClientProvider client={client}>
          {surface}
          {surface}
        </QueryClientProvider>,
      )
      const buttons = await waitFor(() => {
        const all = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="git-button"] [data-action="push"]')]
        expect(all).toHaveLength(2)
        expect(all.every((el) => !el.disabled)).toBe(true)
        return all
      })
      fireEvent.click(buttons[0]!)
      await waitFor(() => expect(buttons[1]!.textContent).toBe('Pushing…'))
      expect(buttons[1]!.disabled).toBe(true)
      fireEvent.click(buttons[1]!)
      expect(sent.filter((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toHaveLength(1)
    })
  })

  describe('an agent step stays busy for the turn it started — not the session', () => {
    const behind = () =>
      stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 4, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
      })
    const live = (status: RunStatus, withPr = true) =>
      run(status, {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        baseBranch: 'origin/main',
        ...(withPr ? { pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311' } : {}),
      })
    const gitButton = () => document.querySelector('[data-slot="git-button"] button') as HTMLButtonElement | null
    /** One query client across rerenders, so only the run record changes between them. */
    function renderLive(status: RunStatus, withPr = true) {
      const client = createQueryClient()
      const tree = (record: ApiRun) => (
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/tasks/r1']}>
            <Routes>
              <Route path="/tasks/:id" element={<RunHeader run={record} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      )
      const view = render(tree(live(status, withPr)))
      return (next: RunStatus) => view.rerender(tree(live(next, withPr)))
    }
    async function clickUpdateBranch(sent: SentRequest[]) {
      const button = await waitFor(() => {
        expect(gitButton()?.textContent).toBe('Update branch')
        return gitButton()!
      })
      fireEvent.click(button)
      await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toBe(true))
      await waitFor(() => expect(gitButton()?.textContent).toBe('Updating branch…'))
    }

    it('a "needs you" session: busy through the turn, back once it returns to waiting', async () => {
      const sent = behind()
      const setStatus = renderLive('waiting')
      await clickUpdateBranch(sent)
      setStatus('running')
      expect(gitButton()?.textContent).toBe('Updating branch…')
      expect(gitButton()?.disabled).toBe(true)
      setStatus('waiting')
      await waitFor(() => expect(gitButton()?.textContent).toBe('Update branch'))
      expect(gitButton()?.disabled).toBe(false)
    })

    it('after a Create PR turn, the PR the agent opened is looked up by branch and recorded', async () => {
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 0, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/runs/r1/pr/adopt': () => jsonResponse({ found: true, url: 'https://github.com/o/r/pull/9' }),
      })
      const setStatus = renderLive('waiting', false)
      const button = await waitFor(() => {
        const el = document.querySelector('[data-slot="git-button"] [data-action="create-pr"]') as HTMLButtonElement | null
        expect(el?.disabled).toBe(false)
        return el!
      })
      fireEvent.click(button)
      await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toBe(true))
      setStatus('running')
      expect(sent.some((r) => r.path.endsWith('/pr/adopt'))).toBe(false)
      setStatus('waiting')
      await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/pr/adopt'))).toBe(true))
    })

    it('mid-turn the button turns into the next step (Push) — busy, and a click sends nothing more', async () => {
      let gitStatus = { uncommitted: 3, unpushed: 0, behind: 0, ahead: 1 }
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse(gitStatus),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/repo': () => jsonResponse({ info: { remote: 'git@github.com:open-mercato/cezar.git' } }),
      })
      const client = createQueryClient()
      const tree = (status: RunStatus) => (
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/tasks/r1']}>
            <Routes>
              <Route
                path="/tasks/:id"
                element={
                  <RunHeader
                    run={run(status, {
                      worktreePath: '/tmp/wt/r1',
                      branch: 'cez/r1',
                      pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1311',
                    })}
                  />
                }
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      )
      const view = render(tree('waiting'))
      const commitPush = await waitFor(() => {
        const el = document.querySelector('[data-slot="git-button"] [data-action="commit-push"]') as HTMLButtonElement | null
        expect(el?.disabled).toBe(false)
        return el!
      })
      fireEvent.click(commitPush)
      const messages = () => sent.filter((r) => r.method === 'POST' && r.path.endsWith('/messages'))
      await waitFor(() => expect(messages()).toHaveLength(1))
      view.rerender(tree('running'))
      gitStatus = { uncommitted: 0, unpushed: 2, behind: 0, ahead: 2 }
      await act(() => client.invalidateQueries({ queryKey: queryKeys.runs.gitStatus('r1') }))
      const push = await waitFor(() => {
        const el = document.querySelector('[data-slot="git-button"] [data-action="push"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(push.disabled).toBe(true)
      expect(push.textContent).toBe('Committing and pushing…')
      fireEvent.click(push)
      expect(messages()).toHaveLength(1)
    })

    it('sent mid-turn: the turn already running is not the step’s — busy until its own turn ends, adoption only then', async () => {
      const sent = stubFetch({
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 0, ahead: 1 }),
        '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
        '/api/v1/runs/r1/pr/adopt': () => jsonResponse({ found: true, url: 'https://github.com/o/r/pull/9' }),
      })
      const setStatus = renderLive('running', false)
      const button = await waitFor(() => {
        const el = document.querySelector('[data-slot="git-button"] [data-action="create-pr"]') as HTMLButtonElement | null
        expect(el?.disabled).toBe(false)
        return el!
      })
      fireEvent.click(button)
      await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toBe(true))
      const adopted = () => sent.some((r) => r.method === 'POST' && r.path.endsWith('/pr/adopt'))
      setStatus('waiting')
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(gitButton()?.textContent).toBe('Creating PR…')
      expect(adopted()).toBe(false)
      setStatus('running')
      setStatus('waiting')
      await waitFor(() => expect(adopted()).toBe(true))
      await waitFor(() => expect(gitButton()?.textContent).not.toBe('Creating PR…'))
    })

    it('a turn that never shows up releases the step after the grace period', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const sent = behind()
      renderLive('waiting')
      await clickUpdateBranch(sent)
      act(() => {
        vi.advanceTimersByTime(30_000)
      })
      await waitFor(() => expect(gitButton()?.textContent).toBe('Update branch'))
    })
  })

  it('no PR and nothing changed: no git button at all — there is nothing to open a PR from', async () => {
    const sent = stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 0, unpushed: null, behind: 0, ahead: 0 }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(run('running', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1', baseBranch: 'main' }))
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/runs/r1/git/status')).toBe(true))
    await act(async () => {})
    expect(document.querySelector('[data-slot="git-button"]')).toBeNull()
  })

  it('a merged PR leaves nothing to commit or push — the git button goes, the PR chip stays', async () => {
    stubFetch({
      '/api/v1/health': () => jsonResponse({ bootProject: 'acme', forge: { kind: 'github', available: true } }),
      '/api/v1/p/acme/github/ref-status?prs=1283': () =>
        jsonResponse({ available: true, prs: { 1283: 'merged' }, issues: {}, conflicts: [], recheckAfterMs: null }),
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 1, unpushed: 1 }),
    })
    renderHeader(
      run('done', {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/1283',
      }),
    )
    await waitFor(() => expect(document.querySelector('[data-slot="run-meta"] [data-slot="pr-chip"]')).not.toBeNull())
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"]')).toBeNull())
  })

  it('a task working on a declared PR is never offered Create PR', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: 0 }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(
      run('done', {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        markerRefs: { pr: 534 },
        prRefs: [{ number: 534, origin: 'marker', at: '2026-07-14T12:00:00.000Z' }],
      }),
    )
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"] [data-action="commit"]')).not.toBeNull())
    expect(document.querySelector('[data-action="create-pr"]')).toBeNull()
  })

  it('a PR only scraped from the transcript is not the task’s PR — Create PR is still offered', async () => {
    stubFetch({
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null }),
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true } }),
    })
    renderHeader(
      run('done', {
        worktreePath: '/tmp/wt/r1',
        branch: 'cez/r1',
        referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/534',
        prRefs: [
          { number: 534, url: 'https://github.com/open-mercato/cezar/pull/534', origin: 'legacy', at: '2026-07-14T12:00:00.000Z' },
        ],
      }),
    )
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"] [data-action="create-pr"]')).not.toBeNull())
  })

  it('offers Create PR in a non-boot GitHub project even when the boot folder has no forge', async () => {
    const status = () => jsonResponse({ uncommitted: 2, unpushed: null })
    stubFetch({
      '/api/v1/health': () =>
        jsonResponse({ bootProject: 'home', forge: null, checks: [{ name: 'gh', available: true }] }),
      '/api/v1/projects': () =>
        jsonResponse({
          bootProject: 'home',
          projectsDir: '/repos',
          projects: [{ id: 'shop', name: 'shop', root: '/repos/shop', addedAt: '', lastOpenedAt: '', source: 'local', status: 'ok', forge: 'github' }],
        }),
      '/api/v1/repo': () => jsonResponse({ info: { root: '/repos/shop', branch: 'main', remote: 'origin' } }),
      '/api/v1/p/shop/repo': () => jsonResponse({ info: { root: '/repos/shop', branch: 'main', remote: 'origin' } }),
      '/api/v1/runs/r1/git/status': status,
      '/api/v1/p/shop/runs/r1/git/status': status,
      '/api/v1/p/shop/runs': () => jsonResponse([]),
    })
    const record = run('done', { worktreePath: '/tmp/wt/r1', branch: 'cez/r1' })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[`/tasks/${record.id}`]}>
          <ProjectScopeProvider projectId="shop">
            <Routes>
              <Route path="/tasks/:id" element={<RunHeader run={record} />} />
            </Routes>
          </ProjectScopeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(document.querySelector('[data-slot="git-button"] [data-action="create-pr"]')).not.toBeNull())
  })

  it('a trunk task in a non-boot GitHub project offers Create PR under Commit to main', async () => {
    const status = () => jsonResponse({ uncommitted: 2, unpushed: 0, behind: 0 })
    const config = () => jsonResponse({ landing: 'auto', landingBlocked: null, baseBranch: 'main', defaultRunner: 'claude' })
    stubFetch({
      '/api/v1/health': () =>
        jsonResponse({ bootProject: 'home', forge: null, checks: [{ name: 'gh', available: true }] }),
      '/api/v1/projects': () =>
        jsonResponse({
          bootProject: 'home',
          projectsDir: '/repos',
          projects: [{ id: 'shop', name: 'shop', root: '/repos/shop', addedAt: '', lastOpenedAt: '', source: 'local', status: 'ok', forge: 'github' }],
        }),
      '/api/v1/p/shop/repo': () => jsonResponse({ info: { root: '/repos/shop', branch: 'main', remote: 'origin' } }),
      '/api/v1/p/shop/config': config,
      '/api/v1/p/shop/runs/r1/git/status': status,
      '/api/v1/p/shop/runs': () => jsonResponse([]),
    })
    const record = run('done', { worktree: false })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[`/tasks/${record.id}`]}>
          <ProjectScopeProvider projectId="shop">
            <Routes>
              <Route path="/tasks/:id" element={<RunHeader run={record} />} />
            </Routes>
          </ProjectScopeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const chevron = await waitFor(() => {
      const el = document.querySelector('[data-slot="git-button"] [aria-label="More ways to commit to main"]')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.pointerDown(chevron)
    const menu = await screen.findByRole('menu')
    const createPr = menu.querySelector('[data-action="create-pr"]')
    expect(createPr).not.toBeNull()
    expect(createPr!.getAttribute('aria-disabled')).not.toBe('true')
    expect(menu.textContent).not.toContain('no supported forge remote')
  })

  describe('a trunk-based project with the Answer button showing', () => {
    const project = (landing: 'auto' | null, landingBlocked: string | null = null) => ({
      '/api/v1/health': () => jsonResponse({ forge: { kind: 'github', available: true }, checks: [{ name: 'gh', available: true }] }),
      '/api/v1/config': () =>
        jsonResponse(landing
          ? { profile: 'trunk', taskWorkspace: 'in-place', landing, landingBlocked, baseBranch: 'main', defaultRunner: 'claude', requiredChecks: ['npm test'] }
          : { profile: null, taskWorkspace: null, landing: null, landingBlocked: null, baseBranch: 'main', defaultRunner: 'claude' }),
      '/api/v1/repo': () => jsonResponse({ info: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/repo.git' } }),
      '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 3, unpushed: 0, behind: 0, ahead: 0, baseRemote: 'origin', baseTracked: true }),
    })
    const worktreeTask = { worktreePath: '/repo/.ai/cezar/worktrees/r1', branch: 'cez/r1', baseBranch: 'main' }
    const gitButton = (action: string) => document.querySelector(`[data-slot="git-button"] [data-action="${action}"]`)

    it('an in-place task offers Commit to main', async () => {
      stubFetch(project('auto'))
      renderHeader(run('waiting', { worktree: false }))
      expect(primaryRow().getByRole('button', { name: 'Answer' })).toBeTruthy()
      await waitFor(() => expect(gitButton('land')?.textContent).toBe('Commit to main'))
      expect(gitButton('create-pr')).toBeNull()
    })

    it('a worktree task offers Commit to main, sent to its agent, with Create PR under the chevron', async () => {
      const sent = stubFetch(project('auto'))
      renderHeader(run('waiting', worktreeTask))
      expect(primaryRow().getByRole('button', { name: 'Answer' })).toBeTruthy()
      await waitFor(() => expect(gitButton('land')?.textContent).toBe('Commit to main'))
      fireEvent.pointerDown(document.querySelector('[data-slot="git-button"] [aria-label="More ways to commit to main"]')!)
      const menu = await screen.findByRole('menu')
      expect(menu.querySelector('[data-action="create-pr"]')).not.toBeNull()
      fireEvent.keyDown(menu, { key: 'Escape' })
      fireEvent.click(gitButton('land')!)
      await waitFor(() =>
        expect(sent.some((request) => request.method === 'POST' && JSON.stringify(request.body ?? '').includes('Commit to main:'))).toBe(true),
      )
      const prompt = JSON.stringify(sent.find((request) => request.method === 'POST' && JSON.stringify(request.body ?? '').includes('Commit to main:'))?.body)
      expect(prompt).toContain('npm test')
      expect(prompt).toContain('git push origin HEAD:main')
    })

    it('a read-only worktree task, or a project whose auto-land is blocked, keeps Create PR', async () => {
      stubFetch(project('auto'))
      renderHeader(run('waiting', { ...worktreeTask, readOnly: true }))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
      cleanup()
      stubFetch(project('auto', 'auto-land is not honored: .ai/cezar/config.json is tracked by git'))
      renderHeader(run('waiting', worktreeTask))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('a dispatch child keeps Create PR: its work goes back to its parent, not to main', async () => {
      stubFetch(project('auto'))
      renderHeader(run('waiting', { ...worktreeTask, dispatch: { rootRunId: 'root', parentRunId: 'root', kind: 'implement' } }))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('a worktree task based on another branch (develop) keeps Create PR: its ahead never reads main', async () => {
      stubFetch(project('auto'))
      renderHeader(run('waiting', { ...worktreeTask, baseBranch: 'develop' }))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('a clone whose main tracks upstream lands there, on the remote git status measured against', async () => {
      const sent = stubFetch({
        ...project('auto'),
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 1, unpushed: 0, behind: 0, ahead: 0, baseRemote: 'upstream', baseTracked: true }),
      })
      renderHeader(run('waiting', { ...worktreeTask, baseBranch: 'upstream/main' }))
      await waitFor(() => expect(gitButton('land')?.textContent).toBe('Commit to main'))
      fireEvent.click(gitButton('land')!)
      await waitFor(() =>
        expect(sent.some((request) => request.method === 'POST' && JSON.stringify(request.body ?? '').includes('git push upstream HEAD:main'))).toBe(true),
      )
    })

    it('a fork clone whose main tracks the fork keeps Create PR: landInPlace would push to the fork, not upstream', async () => {
      stubFetch({
        ...project('auto'),
        '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 1, unpushed: 0, behind: 0, ahead: 1, baseRemote: 'upstream', baseTracked: false }),
      })
      renderHeader(run('waiting', { ...worktreeTask, baseBranch: 'upstream/main' }))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('a task based on origin/main: no button while git status loads, then Commit to main from the remote name', async () => {
      let answer: (response: Response) => void = () => {}
      const pending = new Promise<Response>((resolve) => { answer = resolve })
      stubFetch({ ...project('auto'), '/api/v1/runs/r1/git/status': () => pending as unknown as Response })
      renderHeader(run('waiting', { ...worktreeTask, baseBranch: 'origin/main' }))
      expect(primaryRow().getByRole('button', { name: 'Answer' })).toBeTruthy()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(document.querySelector('[data-slot="git-button"]')).toBeNull()
      await act(async () => answer(jsonResponse({ uncommitted: 1, unpushed: 0, behind: 0, ahead: 0, baseRemote: 'origin', baseTracked: true })))
      await waitFor(() => expect(gitButton('land')?.textContent).toBe('Commit to main'))
    })

    it('with no base remote (a local-only repo, or a base ref never fetched) the branch keeps its own step', async () => {
      stubFetch({ ...project('auto'), '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null, behind: 0, ahead: 1 }) })
      renderHeader(run('waiting', { ...worktreeTask, baseBranch: 'origin/main' }))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
      cleanup()
      stubFetch({ ...project('auto'), '/api/v1/runs/r1/git/status': () => jsonResponse({ uncommitted: 2, unpushed: null, behind: 0, ahead: 1 }) })
      renderHeader(run('waiting', worktreeTask))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('a failed git status still leaves the branch step (Create PR), not an empty slot', async () => {
      stubFetch({ ...project('auto'), '/api/v1/runs/r1/git/status': () => jsonResponse({ error: 'boom' }, 500) })
      renderHeader(run('waiting', worktreeTask))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })

    it('outside a trunk-based project the same worktree task keeps Create PR', async () => {
      stubFetch(project(null))
      renderHeader(run('waiting', worktreeTask))
      await waitFor(() => expect(gitButton('create-pr')).not.toBeNull())
      expect(gitButton('land')).toBeNull()
    })
  })

  it('the title row reserves the git button’s height, so the header does not jump without it', () => {
    stubFetch()
    renderHeader(run('done'))
    expect(document.querySelector('[data-slot="git-button"]')).toBeNull()
    const row = document.querySelector('[data-slot="run-title-row"]') as HTMLElement
    expect(row.className).toContain('min-h-[30px]')
  })

  it('a run with no worktree shows no git button at all', () => {
    stubFetch()
    renderHeader(run('done'))
    expect(document.querySelector('[data-slot="git-button"]')).toBeNull()
  })

  it('VS Code is absent everywhere — the open-in-editor endpoint does not exist yet (R5)', () => {
    stubFetch()
    renderHeader(run('done'))
    expect(screen.queryByRole('button', { name: /vs code/i })).toBeNull()
  })

  it('the ⋯ menu is there for every status', () => {
    stubFetch()
    renderHeader(run('running'))
    expect(screen.getByRole('button', { name: 'More actions' })).not.toBeNull()
  })
})
