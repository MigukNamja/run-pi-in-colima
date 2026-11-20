import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { RunHeader } from './run-header'
import { commitPrompt, pushPrompt } from './run-actions'
import { step, run, jsonResponse, stubFetch, renderHeader, gitButtonText, type SentRequest, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('action bar visibility per status (the legacy rules, rendered)', () => {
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
})
