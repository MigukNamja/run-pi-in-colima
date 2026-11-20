import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { run, jsonResponse, stubFetch, renderHeader, itemActions, renderGitTab, tooltipOf, openMore, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('actions hit their endpoints', () => {
  it('End session (a waiting run, off the Session tab) → POST /finish, from the ⋯ menu', async () => {
    const sent = stubFetch()
    renderGitTab(run('waiting'))
    fireEvent.click((await openMore()).getByRole('menuitem', { name: 'End session' }))
    await waitFor(() => {
      expect(sent.some((r) => r.method === 'POST' && r.path === '/api/v1/runs/r1/finish')).toBe(true)
    })
  })

  it('the Session tab leaves End session to the hint over the composer; a review offers none', async () => {
    stubFetch()
    renderHeader(run('waiting'))
    expect(itemActions().queryByRole('button', { name: 'More actions' })).toBeNull()
    cleanup()
    stubFetch()
    renderGitTab(run('review'))
    expect(itemActions().queryByRole('button', { name: 'More actions' })).toBeNull()
  })

  it('Archive → POST /archive with the flipped flag', async () => {
    const sent = stubFetch()
    renderHeader(run('done', { archived: true }))
    fireEvent.click(itemActions().getByRole('button', { name: 'Unarchive' }))
    await waitFor(() => {
      expect(sent.find((r) => r.path === '/api/v1/runs/r1/archive')?.body).toEqual({ archived: false, surface: 'task_view' })
    })
  })

  it('Pin → POST /pin with the flipped flag, and reads Unpin once pinned (#935)', async () => {
    const sent = stubFetch()
    renderHeader(run('done'))
    fireEvent.click(itemActions().getByRole('button', { name: 'Pin' }))
    await waitFor(() => {
      expect(sent.find((r) => r.path === '/api/v1/runs/r1/pin')?.body).toEqual({ pinned: true, surface: 'task_view' })
    })

    cleanup()
    const unpinning = stubFetch()
    renderHeader(run('done', { pinned: true, pinnedAt: '2026-08-29T10:00:00.000Z' }))
    const unpin = itemActions().getByRole('button', { name: 'Unpin' })
    expect(unpin.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(unpin)
    await waitFor(() => {
      expect(unpinning.find((r) => r.path === '/api/v1/runs/r1/pin')?.body).toEqual({ pinned: false, surface: 'task_view' })
    })
  })

  it('an archived run cannot be pinned — archiving retires it (#935)', async () => {
    const sent = stubFetch()
    renderHeader(run('done', { archived: true }))
    const pin = itemActions().getByRole('button', { name: 'Pin' })
    expect(pin.getAttribute('aria-disabled')).toBe('true')
    expect(await tooltipOf(pin)).toBe('Archived tasks can’t be pinned')
    fireEvent.click(pin)
    await act(() => Promise.resolve())
    expect(sent.some((r) => r.path === '/api/v1/runs/r1/pin')).toBe(false)
  })

  it('Pin is in the mobile kebab too', async () => {
    stubFetch()
    renderHeader(run('running'))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Run actions' }))
    const menu = within(await screen.findByRole('menu'))
    expect(menu.getByRole('menuitem', { name: 'Pin' })).not.toBeNull()
  })

  it('the Session tab leaves Stop to the composer; other tabs offer it in ⋯', async () => {
    stubFetch()
    renderHeader(run('running'))
    expect(itemActions().queryByRole('button', { name: 'More actions' })).toBeNull()

    cleanup()
    stubFetch()
    renderGitTab(run('running'))
    const menu = await openMore()
    expect(menu.getByRole('menuitem', { name: 'Stop' })).not.toBeNull()
  })

  it('Stop asks first — the POST fires only after the confirm dialog', async () => {
    const sent = stubFetch()
    renderGitTab(run('running'))
    fireEvent.click((await openMore()).getByRole('menuitem', { name: 'Stop' }))

    expect(sent.some((r) => r.path === '/api/v1/runs/r1/cancel')).toBe(false)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop the run' }))
    await waitFor(() => {
      expect(sent.some((r) => r.method === 'POST' && r.path === '/api/v1/runs/r1/cancel')).toBe(true)
    })
  })

  it('Delete confirms, DELETEs, and navigates home', async () => {
    const sent = stubFetch()
    renderHeader(run('failed'))
    fireEvent.click(itemActions().getByRole('button', { name: 'Delete' }))

    expect(sent.some((r) => r.method === 'DELETE')).toBe(false)
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(sent.some((r) => r.method === 'DELETE' && r.path === '/api/v1/runs/r1')).toBe(true)
    })
    await waitFor(() => {
      expect(document.querySelector('[data-slot="home-probe"]')).not.toBeNull()
    })
  })

  it('the delete confirm button stays "Delete" even for a long task name, which appears in the description instead (#403)', async () => {
    const longTitle = 'create a github issue for saving unsuccessfully finished tasks automatically'
    renderHeader(run('failed', { titleSummary: longTitle }))
    fireEvent.click(itemActions().getByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('button', { name: 'Delete' })).not.toBeNull()
    expect(within(dialog).getByText(longTitle)).not.toBeNull()
  })

  it('dismissing the confirm keeps the run', async () => {
    const sent = stubFetch()
    renderHeader(run('done'))
    fireEvent.click(itemActions().getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull()
    })
    expect(sent.some((r) => r.method === 'DELETE')).toBe(false)
  })

  it('a refused action surfaces the server message as a danger toast and refetches the record', async () => {
    const sent = stubFetch({
      '/api/v1/runs/r1/archive': () => jsonResponse({ error: 'run is still active' }, 409),
    })
    renderHeader(run('done'))
    const listReadsBefore = sent.filter((r) => r.method === 'GET' && r.path === '/api/v1/runs').length
    fireEvent.click(itemActions().getByRole('button', { name: 'Archive' }))
    const item = await screen.findByRole('status')
    expect(item.textContent).toBe('run is still active')
    expect(item.getAttribute('data-tone')).toBe('danger')
    await waitFor(() =>
      expect(sent.filter((r) => r.method === 'GET' && r.path === '/api/v1/runs').length).toBeGreaterThan(
        listReadsBefore,
      ),
    )
  })
})
