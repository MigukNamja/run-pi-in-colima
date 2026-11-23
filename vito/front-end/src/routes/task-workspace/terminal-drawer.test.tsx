import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TerminalSession } from '@open-mercato/cezar-api-client'

/**
 * The terminal drawer's tab lifecycle (spec `.ai/specs/2026-10-07-task-workspace.md` §6).
 *
 * Two regressions live here, both of which were invisible without a test at this level:
 *
 *  - `Stop` CLOSED the tab. §6 is explicit — "Stop interrupts; the tab's X closes… Stop
 *    sends Ctrl-C" — and you stop a build precisely so you can read in that same pane why it was
 *    wrong. The code that did otherwise justified itself by citing a §11 sentence this spec does
 *    not contain.
 *  - A closed tab CAME BACK. The server retained an explicitly killed session for a minute, and
 *    the drawer reconciles its strip against the server list every two seconds, so the tab the
 *    user had just closed reappeared. Fixed server-side; pinned from this end too, because this
 *    is the component whose poll made it visible.
 */

const getRunTerminal = vi.fn()
const createRunTerminal = vi.fn()
const stopRunTerminal = vi.fn(async () => undefined)
const writeRunTerminal = vi.fn(async () => undefined)

vi.mock('@/api/client', () => ({
  getRunTerminal: (...args: unknown[]) => getRunTerminal(...(args as [])),
  createRunTerminal: (...args: unknown[]) => createRunTerminal(...(args as [])),
  stopRunTerminal: (...args: unknown[]) => stopRunTerminal(...(args as [])),
  writeRunTerminal: (...args: unknown[]) => writeRunTerminal(...(args as [])),
}))

vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: { repo: { root: '/tmp/project' }, capabilities: { terminal: true } } }),
}))

vi.mock('./terminal-pane', () => ({
  TerminalPane: ({ session }: { session: TerminalSession }) => (
    <div data-testid="pane" data-session={session.id} />
  ),
}))

vi.mock('./terminal-extras', () => ({
  CommandPicker: () => null,
  DetectedUrlsStrip: () => null,
}))

const { TerminalDrawer } = await import('./terminal-drawer')
const { taskTerminalScope } = await import('./terminal-scope')

function session(id: string, overrides: Partial<TerminalSession> = {}): TerminalSession {
  return {
    id,
    runId: 'r1',
    cwd: '/tmp/wt/r1',
    shell: '/bin/zsh',
    cols: 80,
    rows: 24,
    startedAt: '2026-10-08T01:00:00.000Z',
    exitCode: null,
    label: `Terminal ${id}`,
    busy: false,
    topic: `terminal:${id}`,
    ...overrides,
  }
}

const drawer = (onClose = () => {}) =>
  render(
    <TerminalDrawer
      scope={taskTerminalScope('r1')}
      height={320}
      onHeightChange={() => {}}
      onClose={onClose}
      onOpenInBrowser={() => true}
    />,
  )

/** The strip's tabs, in order, by the label the server gave each one. */
const tabNames = () => screen.queryAllByRole('tab').map((tab) => tab.textContent)

beforeEach(() => {
  getRunTerminal.mockReset()
  createRunTerminal.mockReset()
  stopRunTerminal.mockClear()
  writeRunTerminal.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('TerminalDrawer — opening', () => {
  it('reattaches to a live session instead of forking a second shell', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1')] })
    drawer()

    await waitFor(() => expect(screen.getByTestId('pane').getAttribute('data-session')).toBe('s-1'))
    expect(createRunTerminal).not.toHaveBeenCalled()
  })

  it('starts a fresh shell when the task has only a CORPSE to offer', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('dead', { exitCode: 0 })] })
    createRunTerminal.mockResolvedValue(session('s-new'))
    drawer()

    await waitFor(() => expect(createRunTerminal).toHaveBeenCalledWith('r1', {}))
    expect(screen.getByTestId('pane').getAttribute('data-session')).toBe('s-new')
  })
})

describe('TerminalDrawer — Stop', () => {
  it('sends Ctrl-C and KEEPS the tab', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1', { busy: true })] })
    drawer()
    await waitFor(() => expect(screen.queryByTestId('pane')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }))

    expect(writeRunTerminal).toHaveBeenCalledWith('r1', 's-1', '\x03')
    expect(stopRunTerminal).not.toHaveBeenCalled()
    expect(screen.getByTestId('pane').getAttribute('data-session')).toBe('s-1')
  })
})

describe('TerminalDrawer — choosing a shell', () => {
  it('asks which shell when the host offers more than one', async () => {
    getRunTerminal.mockResolvedValue({
      available: true,
      sessions: [session('s-1')],
      shells: ['/bin/zsh', '/bin/bash', '/bin/sh'],
    })
    createRunTerminal.mockResolvedValue(session('s-2'))
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(1))

    fireEvent.pointerDown(
      screen.getByRole('button', { name: 'New terminal tab' }),
      new MouseEvent('pointerdown', { bubbles: true }),
    )
    const bash = await screen.findByText('/bin/bash')
    fireEvent.click(bash)

    await waitFor(() => expect(createRunTerminal).toHaveBeenCalledWith('r1', { shell: '/bin/bash' }))
  })

  it('just opens the default when there is only one', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1')], shells: ['/bin/zsh'] })
    createRunTerminal.mockResolvedValue(session('s-2'))
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'New terminal tab' }))

    await waitFor(() => expect(createRunTerminal).toHaveBeenCalledWith('r1', {}))
  })

  it('leaves the choice out when the server sends no list', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1')] })
    createRunTerminal.mockResolvedValue(session('s-2'))
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'New terminal tab' }))

    await waitFor(() => expect(createRunTerminal).toHaveBeenCalledWith('r1', {}))
  })
})

describe('TerminalDrawer — closing a tab', () => {
  it('does not let the poll put a closed tab back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1'), session('s-2')] })
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(2))

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal s-1' }))
    expect(stopRunTerminal).toHaveBeenCalledWith('r1', 's-1')
    await waitFor(() => expect(tabNames()).toHaveLength(1))

    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-2')] })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(tabNames()).toEqual(['Terminal s-2'])
  })

  it('asks first when something is running in it, and takes the tree on confirm', async () => {
    getRunTerminal.mockResolvedValue({
      available: true,
      sessions: [session('s-1', { busy: true, label: 'npm run build' }), session('s-2')],
    })
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(2))

    fireEvent.click(screen.getByRole('button', { name: 'Close npm run build' }))
    expect(stopRunTerminal).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(stopRunTerminal).toHaveBeenCalledWith('r1', 's-1'))
  })

  it('asks first when the host cannot tell whether anything is running', async () => {
    getRunTerminal.mockResolvedValue({
      available: true,
      sessions: [session('s-1', { busy: null }), session('s-2')],
    })
    drawer()
    await waitFor(() => expect(tabNames()).toHaveLength(2))

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal s-1' }))
    expect(stopRunTerminal).not.toHaveBeenCalled()

    expect(await screen.findByText(/cannot tell whether something is still running/)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }))
    await waitFor(() => expect(stopRunTerminal).toHaveBeenCalledWith('r1', 's-1'))
  })

  it('offers no Stop when busy-ness is unknown', async () => {
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1', { busy: null })] })
    drawer()
    await waitFor(() => expect(screen.queryByTestId('pane')).not.toBeNull())

    expect(screen.queryByRole('button', { name: /^Stop$/ })).toBeNull()
  })

  it('hides the drawer when the last tab goes', async () => {
    const onClose = vi.fn()
    getRunTerminal.mockResolvedValue({ available: true, sessions: [session('s-1')] })
    drawer(onClose)
    await waitFor(() => expect(tabNames()).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal s-1' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
