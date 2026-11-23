import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { run, jsonResponse, stubFetch, renderHeader, actionBar, itemActions, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('lifecycle-aware task deletion', () => {
  const operation = {id:'11111111-1111-4111-8111-111111111111',worktreeId:'22222222-2222-4222-8222-222222222222',generation:1,phase:'teardown',intent:'delete-task',state:'queued',revision:0,createdAt:'now',updatedAt:'now',history:[],entries:[],allowedActions:['stop']}
  it.each([true, false])('requests cleanup and keeps the task page for a %s managed projection', async managed => {
    const sent = stubFetch({
      '/api/v1/config': () => jsonResponse({worktreeLifecycle:{afterCreate:[],beforeRemove:[{id:'33333333-3333-4333-8333-333333333333',command:'echo cleanup'}]}}),
      '/api/v1/worktree-lifecycle/operations': () => jsonResponse({operation}, 202),
    })
    renderHeader(run('done', {worktreePath:'/project/.ai/cezar/worktrees/r1', ...(managed ? {worktreeLifecycle:{worktreeId:operation.worktreeId,generation:1,needsAttention:false}} : {})}))
    fireEvent.click((await openMenu()).getByRole('menuitem',{name:'Delete…'}))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button',{name:'Delete'}))
    await waitFor(() => expect(sent.some(request => request.path === '/api/v1/worktree-lifecycle/operations' && request.method === 'POST')).toBe(true))
    expect(sent.some(request => request.method === 'DELETE')).toBe(false)
    expect(sent.find(request => request.path === '/api/v1/worktree-lifecycle/operations')?.body).toMatchObject({runId:'r1',intent:'delete-task',requestId:expect.any(String)})
    await screen.findByText('Cleanup requested. The task is kept until cleanup completes.')
    expect(document.querySelector('[data-slot="home-probe"]')).toBeNull()
  })
  it('greys Delete out for a finished task whose cleanup is still running', async () => {
    stubFetch()
    renderHeader(run('done',{worktreeLifecycle:{worktreeId:operation.worktreeId,generation:1,activeOperationId:operation.id,phase:'teardown',state:'running',needsAttention:false}}))
    const row = (await openMenu()).getByRole('menuitem',{name:'Delete…'})
    expect(row.getAttribute('data-disabled')).not.toBeNull()
    expect(detailOf(row)).toBe('Resolve the worktree operation first')
  })

  it('hides ordinary task actions while lifecycle recovery owns the worktree', async () => {
    stubFetch()
    renderHeader(run('waiting',{worktreeLifecycle:{worktreeId:operation.worktreeId,generation:1,activeOperationId:operation.id,phase:'setup',state:'needs_attention',needsAttention:true}}))
    expect(primaryLabel()).toBeNull()
    expect(secondaryLabel()).toBeNull()
    expect((await openMenu()).getByRole('menuitem',{name:'Delete…'}).getAttribute('data-disabled')).not.toBeNull()
  })
})

describe('task worktree removal (#1600)', () => {
  const operation = { id: '11111111-1111-4111-8111-111111111111', worktreeId: '22222222-2222-4222-8222-222222222222', generation: 1, phase: 'teardown', intent: 'reclaim', state: 'queued', revision: 0, createdAt: 'now', updatedAt: 'now', history: [], entries: [], allowedActions: ['stop'] }
  const record = () => run('done', { worktreePath: '/project/.ai/cezar/worktrees/r1', branch: 'cez/r1' })
  const clean = { uncommitted: 0, unpushed: null, behind: 0, ahead: 1 }
  const endpoint = '/api/v1/worktree-lifecycle/operations'
  async function openRemoval() {
    fireEvent.click((await openMenu()).getByRole('menuitem', { name: 'Remove worktree…' }))
    return within(await screen.findByRole('alertdialog'))
  }
  it.each([{ managed: false }, { managed: true }])('confirms reclaim from the menu (managed=$managed) without deleting or navigating', async ({ managed }) => {
    const sent = stubFetch({ '/api/v1/runs/r1/git/status': () => jsonResponse(clean), [endpoint]: () => jsonResponse({ operation }, 202) })
    renderHeader({ ...record(), ...(managed ? { worktreeLifecycle: { worktreeId: operation.worktreeId, generation: 1, needsAttention: false } } : {}) })
    const dialog = await openRemoval()
    expect(dialog.getByText(/including unpushed commits/)).not.toBeNull()
    expect(dialog.getByText(/Ignored local files/)).not.toBeNull()
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Remove worktree' }).hasAttribute('disabled')).toBe(false))
    expect(sent.filter(request => request.path === endpoint)).toHaveLength(0)
    fireEvent.click(dialog.getByRole('button', { name: 'Remove worktree' }))
    await screen.findByText('Worktree removal requested. Follow cleanup progress on this task.')
    expect(sent.find(request => request.path === endpoint)?.body).toEqual({ requestId: expect.any(String), runId: 'r1', intent: 'reclaim' })
    expect(sent.some(request => request.method === 'DELETE' || request.path.includes('remove-worktree'))).toBe(false)
    expect(document.querySelector('[data-slot="home-probe"]')).toBeNull()
  })
  it('Cancel retains everything and launches no operation', async () => {
    const sent = stubFetch({ '/api/v1/runs/r1/git/status': () => jsonResponse(clean) })
    renderHeader(record())
    const dialog = await openRemoval()
    fireEvent.click(dialog.getByRole('button', { name: 'Keep worktree' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(sent.some(request => request.method !== 'GET')).toBe(false)
  })
  it.each([
    { name: 'dirty', response: () => jsonResponse({ ...clean, uncommitted: 2 }), message: /This worktree has uncommitted/ },
    { name: 'missing', response: () => jsonResponse({ error: 'Worktree missing' }, 409), message: /Could not check/ },
    { name: 'unknown', response: () => jsonResponse({}), message: /Could not check/ },
  ])('refuses a $name checkout before removal', async ({ response, message }) => {
    const sent = stubFetch({ '/api/v1/runs/r1/git/status': response })
    renderHeader(record())
    const dialog = await openRemoval()
    await dialog.findByText(message)
    expect(dialog.getByRole('button', { name: 'Remove worktree' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: 'Remove worktree' }))
    expect(sent.some(request => request.path === endpoint)).toBe(false)
  })
  it('rechecks dirty status on submit and never requests removal when it changed', async () => {
    let dirty = false
    const sent = stubFetch({ '/api/v1/runs/r1/git/status': () => jsonResponse({ ...clean, uncommitted: dirty ? 1 : 0 }) })
    renderHeader(record())
    const dialog = await openRemoval()
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Remove worktree' }).hasAttribute('disabled')).toBe(false))
    dirty = true
    fireEvent.click(dialog.getByRole('button', { name: 'Remove worktree' }))
    await screen.findByText('Commit or stash uncommitted changes before removing the worktree.')
    expect(sent.some(request => request.path === endpoint)).toBe(false)
    expect(screen.queryByRole('alertdialog')).not.toBeNull()
  })
  it('surfaces a lifecycle conflict and retains the page/dialog', async () => {
    stubFetch({ '/api/v1/runs/r1/git/status': () => jsonResponse(clean), [endpoint]: () => jsonResponse({ error: 'Task is active; cancel it before removing its worktree' }, 409) })
    renderHeader(record())
    const dialog = await openRemoval()
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Remove worktree' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(dialog.getByRole('button', { name: 'Remove worktree' }))
    await screen.findByText('Task is active; cancel it before removing its worktree')
    expect(screen.queryByRole('alertdialog')).not.toBeNull()
    expect(document.querySelector('[data-slot="home-probe"]')).toBeNull()
  })
})

describe('the step rail agrees with how the run closed (#2022, #2025)', () => {
  const AT = '2026-11-04T10:00:00.000Z'
  const closing = [step({ status: 'failed', sessionId: 'sess-1', finishedAt: AT })]
  const dotVisual = () => document.querySelector('[data-slot="step-dot"]')?.getAttribute('data-visual')

  it('an idle-closed run paints its closing step orange, not red', () => {
    stubFetch()
    renderHeader(run('failed', { idleClosedAt: AT, steps: closing }))
    expect(dotVisual()).toBe('idle')
  })

  it('a run awaiting an answer paints its closing step amber, even when the idle timer closed it', () => {
    stubFetch()
    renderHeader(run('failed', { idleClosedAt: AT, awaitingAnswerSince: AT, steps: closing }))
    expect(dotVisual()).toBe('answer')
  })

  it('a plain failure stays red', () => {
    stubFetch()
    renderHeader(run('failed', { steps: closing }))
    expect(dotVisual()).toBe('failed')
  })
})

describe('the facts line reads cleanly on both sides of the breakpoint', () => {
  it('no stray dot: each breakpoint only separates what it shows', () => {
    stubFetch()
    renderHeader(run('review', { branch: 'cez/r1', diffStat: { adds: 1, dels: 0, files: 1 } }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const nodes = [...meta.children].filter((node) => node.getAttribute('data-slot') !== 'run-usage')
    const reads = (breakpoint: 'phone' | 'desktop') =>
      nodes
        .filter((node) => {
          const className = node.className
          if (className.includes('max-md:hidden')) return breakpoint === 'desktop'
          if (/(^|\s)md:hidden/.test(className)) return breakpoint === 'phone'
          return !/(^|\s)hidden(\s|$)/.test(className)
        })
        .map((node) => node.textContent?.trim())
    expect(reads('desktop')).toEqual(['quick-task', '·', '1 of 1 done', '·', 'cez/r1', '·', '+1 −0'])
    expect(reads('phone')).toEqual(['Needs review', '·', '1 of 1 done', '·', '+1 −0'])
  })
})
