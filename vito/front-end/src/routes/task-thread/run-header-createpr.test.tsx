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

  it('the mobile kebab is there for every status, holding the same actions', () => {
    stubFetch()
    renderHeader(run('running'))
    expect(screen.getByRole('button', { name: 'Run actions' })).not.toBeNull()
  })
})
