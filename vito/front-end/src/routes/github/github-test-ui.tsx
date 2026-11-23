import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { githubTaskRef } from '@/lib/github-task'
import { GithubRoute } from './github'
import { ISSUE_142, type SentRequest } from './github-test-fixtures'

export function installGithubHooks() {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn()
  })

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    localStorage.clear()
  })

  afterEach(() => {
    act(() => resetToasts())
    cleanup()
    vi.unstubAllGlobals()
  })
}

/** Cold-load the tab at a URL, with the same route map routes.tsx registers — `/github` is the
 *  `index` form of `GithubRoute` (#417) exactly like production, so the remembered-tab redirect
 *  is exercised the same way a real navigation would hit it AND `/github` → `/github/issues/:n`
 *  reconciles as one element type instead of remounting (#730). Getting either wrong here would
 *  hide the very bug the "opens a cross-state hit" tests below exist to catch. */
export function renderAt(entry: string) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/github" element={<GithubRoute view="issues" index />} />
          <Route path="/github/prs" element={<GithubRoute view="prs" />} />
          <Route path="/github/issues/:n" element={<GithubRoute view="issues" />} />
          <Route path="/github/prs/:n" element={<GithubRoute view="prs" />} />
          <Route path="/github/prs/:n/changes" element={<GithubRoute view="prs" changes />} />
          <Route path="/p/:projectId/github" element={<GithubRoute view="issues" index />} />
          <Route path="/p/:projectId/github/prs" element={<GithubRoute view="prs" />} />
          <Route path="/p/:projectId/github/issues/:n" element={<GithubRoute view="issues" />} />
          <Route path="/p/:projectId/github/prs/:n" element={<GithubRoute view="prs" />} />
          <Route path="/p/:projectId/github/prs/:n/changes" element={<GithubRoute view="prs" changes />} />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

export const rows = () => [...document.querySelectorAll<HTMLElement>('[data-slot="gh-row"]')]

export const detail = () => document.querySelector('[data-slot="gh-detail-inner"]')

export const promptField = () =>
  document.querySelector<HTMLTextAreaElement>('[data-slot="gh-custom-prompt"]')!

export const promptValue = () => promptField().value

/** What the composer PRE-FILLS the box with for issue 142 (#524): the item's reference, and
 *  nothing else — no quoted body. `githubTaskRef`'s own byte-for-byte shape is pinned in
 *  `lib/github-task.test.ts`; here it is the baseline every box assertion measures against. */
export const BASE = githubTaskRef(ISSUE_142)

/** The box with `extra` stacked below the pre-filled reference, `insertTemplate`'s separator. */
export const baseWith = (extra: string) => `${BASE}\n\n${extra}`

export async function openDetail(entry = '/github/issues/142') {
  renderAt(entry)
  await waitFor(() => expect(document.querySelector('[data-slot="gh-hand"]')).not.toBeNull())
}

/** Open a pill's dropdown and choose an option by label (Radix opens on pointerDown). */
export async function pickPill(slot: string, label: string) {
  fireEvent.pointerDown(document.querySelector(`[data-slot="${slot}"]`)!)
  let option: HTMLElement | undefined
  await waitFor(() => {
    option = screen.getAllByRole('menuitemradio').find((o) => o.textContent?.includes(label))
    expect(option).toBeDefined()
  })
  fireEvent.click(option as HTMLElement)
}

export const postedRun = (sent: readonly SentRequest[]) =>
  sent.find((request) => request.method === 'POST' && request.path === '/api/v1/runs')?.body

export const waitForAgentRunEnabled = () =>
  waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /Run agent on this/ }).disabled,
    ).toBe(false),
  )

/**
 * Toggle a skill ON through its picker, robustly. cmdk re-renders the option list while the
 * popover opens, so an option `waitFor` just saw can be detached a tick later — clicking a node
 * from a prior poll then hits `null` (#413 flake). Query-and-click atomically on each poll, and
 * key completion on the skill's CHIP appearing so this multi-select toggle can never fire twice
 * and flip it back off. Opens the picker only when neither the option nor the chip is showing
 * yet (clicking the trigger while it is open would close it).
 */
export async function selectSkill(name: string): Promise<void> {
  const chip = `[data-slot="gh-skill-chip"][data-skill="${name}"]`
  const opt = `[data-slot="gh-skill-option"][data-skill="${name}"]`
  if (!document.querySelector(chip) && !document.querySelector(opt)) {
    fireEvent.click(document.querySelector('[data-slot="gh-skills-trigger"]')!)
  }
  await waitFor(() => {
    if (document.querySelector(chip)) return
    const node = document.querySelector<HTMLElement>(opt)
    if (node) fireEvent.click(node)
    throw new Error(`skill "${name}" not selected yet`)
  })
}
