import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'


import { resetDraft } from './new-task-draft'
import { HEALTH_NO_GIT, REPO, REPO_NO_GIT } from './new-task-test-fixtures'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, sourcePill, draftSource, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('picker data flows', () => {
  it('gates variants on git: no repo → pill disabled with the honest reason, base pill gone', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO_NO_GIT })
    renderNewTask()
    await pillReady()
    await openOptions()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(true)
    expect(pill.title).toContain('need a git repository')
    expect(document.querySelector('[data-slot="base-pill"]')).toBeNull()
  })

  it('gates variants on the project repo, not the boot folder: boot without git still offers worktrees', async () => {
    serve({ health: HEALTH_NO_GIT, repo: REPO })
    renderNewTask()
    await pillReady()
    await openOptions()
    const pill = document.querySelector('[data-slot="variants-pill"]') as HTMLButtonElement
    expect(pill.disabled).toBe(false)
    expect(isolationPill()).not.toBeNull()
    fireEvent.change(textarea(), { target: { value: 'Fix the composer git detection' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('worktree')
  })

  it('base branch pill shows config default (falling back to the checkout) and PUTs /api/v1/config', async () => {
    serve({ repo: { ...REPO, baseBranch: 'develop' } })
    renderNewTask()
    await pillReady()
    await openOptions()
    const basePill = () => document.querySelector('[data-slot="base-pill"]') as HTMLElement
    await waitFor(() => expect(basePill()).not.toBeNull())
    expect(basePill().textContent).toBe('develop')

    fireEvent.pointerDown(basePill())
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining('follow checked-out branch (main)'),
      expect.stringContaining('main'),
      expect.stringContaining('develop'),
    ])
    fireEvent.click(options[0] as HTMLElement)
    await waitFor(() =>
      expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/config')).toBe(true),
    )
    expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/config')?.body).toEqual({
      baseBranch: null,
    })
  })

  it('filters base branches by name', async () => {
    serve({ repo: { ...REPO, branches: ['main', 'develop', 'feature/searchable-base'] } })
    renderNewTask()
    await pillReady()
    await openOptions()

    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const search = await screen.findByRole('searchbox', { name: 'Search branches…' })
    fireEvent.change(search, { target: { value: 'searchable' } })

    expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      expect.stringContaining('feature/searchable-base'),
    ])
    expect(screen.queryByText('develop')).toBeNull()

    fireEvent.change(search, { target: { value: 'missing' } })
    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(screen.getByText('No matches found.')).not.toBeNull()

    fireEvent.keyDown(search, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search branches…' })).toBeNull())
    fireEvent.pointerDown(document.querySelector('[data-slot="base-pill"]') as HTMLElement)
    const reopenedSearch = await screen.findByRole('searchbox', { name: 'Search branches…' })
    expect((reopenedSearch as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(4)
  })

  it('opens with NOTHING picked, whatever the last run used', async () => {
    serve({ uiState: { lastTask: { source: 'skill', ref: 'om-fix' } } })
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(sourcePill().textContent).not.toContain('om-fix')
  })

  it('preselects the draft pick, and drops it when the catalog no longer has it', async () => {
    draftSource({ source: 'workflow', ref: 'fix-and-verify' })
    serve()
    renderNewTask()
    await pillReady('fix-and-verify')

    cleanup()
    resetDraft()
    draftSource({ source: 'skill', ref: 'deleted-skill' })
    serve()
    renderNewTask()
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
  })

  it('the source menu groups: Project skills (bold), Workflows, Global last', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')

    const options = [...document.querySelectorAll('[data-slot="source-option"]')]
    expect(options.map((o) => o.getAttribute('data-source-kind'))).toEqual([
      'none', 'skill', 'workflow', 'skill',
    ])
    expect(options.map((o) => o.getAttribute('data-source-ref'))).toEqual([
      null, 'om-fix', 'fix-and-verify', 'deploy',
    ])
    expect(options[0]!.textContent).toContain('No skill')
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent)
    expect(headings).toEqual(['Project skills', 'Workflows', 'Global'])
  })

  it('multi-keyword search: "fix issue" matches om-fix via hyphen-split keywords (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    fireEvent.change(input, { target: { value: 'fix issue' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible.some((o) => o.getAttribute('data-source-ref') === 'om-fix')).toBe(true)
    })
  })

  it('multi-keyword search hides items that do not match all words (#411)', async () => {
    serve()
    renderNewTask()
    await pillReady()
    fireEvent.click(sourcePill())
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    fireEvent.change(input, { target: { value: 'deploy fix' } })
    await waitFor(() => {
      const visible = [...document.querySelectorAll('[data-slot="source-option"]')]
      expect(visible).toHaveLength(0)
    })
  })
})
