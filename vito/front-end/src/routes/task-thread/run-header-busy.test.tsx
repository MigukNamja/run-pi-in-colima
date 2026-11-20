import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { queryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { RunHeader } from './run-header'
import { run, jsonResponse, stubFetch, type SentRequest, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('action bar visibility per status (the legacy rules, rendered)', () => {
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
})
