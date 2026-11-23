import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ProjectScopeProvider } from '@/api/project-scope-context'
import { createQueryClient } from '@/api/query-client'
import { RunHeader } from './run-header'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('action bar visibility per status (the legacy rules, rendered)', () => {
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
