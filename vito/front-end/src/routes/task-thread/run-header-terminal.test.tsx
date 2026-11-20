import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { run, jsonResponse, stubFetch, renderHeader, actionBar, clickTerminalResume, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('Terminal — the copy-command 409 fallback', () => {
  it('copies the server-sent command to the clipboard and says so', async () => {
    const command = "cd '/tmp/wt' && claude --resume sess-1"
    stubFetch({
      '/api/v1/runs/r1/open-in-cli': () =>
        jsonResponse({ error: 'no terminal emulator found', command }, 409),
    })
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    renderHeader(run('done'))
    await clickTerminalResume()

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command))
    expect((await screen.findByRole('status')).textContent).toBe(
      'No terminal found — command copied to clipboard.',
    )
  })

  it('with no clipboard access the toast carries the command itself', async () => {
    const command = "cd '/tmp/wt' && claude --resume sess-1"
    stubFetch({
      '/api/v1/runs/r1/open-in-cli': () =>
        jsonResponse({ error: 'no terminal emulator found', command }, 409),
    })
    vi.stubGlobal('navigator', {})

    renderHeader(run('done'))
    await clickTerminalResume()

    expect((await screen.findByRole('status')).textContent).toBe(`Run manually: ${command}`)
  })

  it('a 409 without a command is an ordinary error toast', async () => {
    stubFetch({
      '/api/v1/runs/r1/open-in-cli': () => jsonResponse({ error: 'no agent session to resume' }, 409),
    })
    renderHeader(run('done'))
    await clickTerminalResume()
    expect((await screen.findByRole('status')).textContent).toBe('no agent session to resume')
  })
})

describe('Terminal — hosted mode (telemetry f179cc7d)', () => {
  const hostedHealth = () => jsonResponse({ capabilities: { localHandoff: false } })

  it('a hosted cockpit offers no Terminal resume, so it never POSTs a refused open-in-cli', async () => {
    const sent = stubFetch({ '/api/v1/health': hostedHealth })
    renderHeader(run('done'))
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/health')).toBe(true))
    await waitFor(() => expect(actionBar().queryByRole('button', { name: 'Open in…' })).toBeNull())
    expect(sent.some((r) => r.path === '/api/v1/runs/r1/open-in-cli')).toBe(false)
  })

  it('the phone kebab drops Terminal too', async () => {
    const sent = stubFetch({ '/api/v1/health': hostedHealth })
    renderHeader(run('done'))
    await waitFor(() => expect(sent.some((r) => r.path === '/api/v1/health')).toBe(true))
    await waitFor(() => expect(actionBar().queryByRole('button', { name: 'Open in…' })).toBeNull())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Run actions' }))
    const menu = within(await screen.findByRole('menu'))
    expect(menu.queryByRole('menuitem', { name: 'Terminal' })).toBeNull()
  })
})

describe('Open in… menu per-target icons (#361)', () => {
  it('renders a known target with its mapped icon, falls back for an unrecognized icon key, and POSTs the clicked id', async () => {
    const sent = stubFetch({
      '/api/v1/open-targets': () =>
        jsonResponse({
          targets: [
            { id: 'idea', label: 'IntelliJ IDEA', icon: 'idea' },
            { id: 'mystery-app', label: 'Mystery App', icon: 'not-a-real-icon' },
            { id: 'no-icon-app', label: 'No Icon App' },
          ],
        }),
    })
    renderHeader(run('done', { worktreePath: '/tmp/wt' }))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Open in…' }))
    const menu = await screen.findByRole('menu')

    const ideaItem = await within(menu).findByRole('menuitem', { name: 'IntelliJ IDEA' })
    expect(ideaItem.querySelector('svg')).not.toBeNull()
    expect(within(menu).getByRole('menuitem', { name: 'Mystery App' }).querySelector('svg')).not.toBeNull()
    expect(within(menu).getByRole('menuitem', { name: 'No Icon App' }).querySelector('svg')).not.toBeNull()

    fireEvent.click(ideaItem)
    await waitFor(() => {
      expect(sent.find((r) => r.path === '/api/v1/runs/r1/open-in')?.body).toEqual({ target: 'idea' })
    })
  })
})
