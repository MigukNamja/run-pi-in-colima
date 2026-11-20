import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { commitPrompt, createPrPrompt, fixChecksPrompt, pushPrompt, resolveConflictsPrompt, updateBranchPrompt } from './run-actions'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('action bar visibility per status (the legacy rules, rendered)', () => {
  it('the git button sits top right; the other actions close the details row', async () => {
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
    const bar = document.querySelector('[data-slot="run-actions"]') as HTMLElement
    expect(bar.closest('[data-slot="run-meta"]')).not.toBeNull()
    expect(bar.querySelector('[data-slot="git-button"]')).toBeNull()
    const button = await waitFor(() => {
      const el = document.querySelector('[data-slot="git-button"]')
      expect(el).not.toBeNull()
      expect(el!.querySelector('[data-action="push"]')).not.toBeNull()
      return el as HTMLElement
    })
    expect(button.closest('[data-slot="run-meta"]')).toBeNull()
    expect(button.closest('[data-slot="run-identity"]')).toBeNull()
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
})
