import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Toaster, resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'

import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, line, run } from './task-thread-test-helpers'

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('ThreadView', () => {
  describe('in-task drafts', () => {
    const DIFF_COMMENTS = [
      { id: 'c1', path: 'src/app/page.tsx', side: 'new', line: 11, body: 'use the shared import', excerpt: 'import {' },
      { id: 'c2', path: 'src/lib/util.ts', side: 'old', line: 4, body: 'why drop this?', excerpt: 'export const x = 1' },
    ]
    const ok = () =>
      new Response(JSON.stringify({ delivered: true }), { status: 200, headers: { 'content-type': 'application/json' } })

    /** The one fetch stub for the diff-comment cases: two stored comments, a `/messages` answer
     *  the case picks, an optional skill catalog, and a recorded request log. */
    const withDiffCommentDraft = (messages: () => Response, skills: { name: string }[] = []) => {
      const sent: { path: string; method: string; body: unknown }[] = []
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      )
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
          const path = String(input)
          const method = init.method ?? 'GET'
          sent.push({ path, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
          const json = (body: unknown) =>
            Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
          if (path === '/api/v1/runs/r1/messages') return Promise.resolve(messages())
          if (path === '/api/v1/providers/status')
            return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
          if (path.includes('/api/v1/skills'))
            return json(skills.map((skill) => ({ ...skill, description: '', path: `/s/${skill.name}.md`, source: 'project' })))
          if (path === '/api/v1/runs/r1/drafts') {
            return json({
              surfaces: {
                'diff-comments': { text: JSON.stringify(DIFF_COMMENTS), images: [], updatedAt: '2026-10-02T00:00:00.000Z' },
              },
            })
          }
          if (path.startsWith('/api/v1/runs/r1/drafts/'))
            return json({ text: '', images: [], updatedAt: '2026-10-02T00:00:00.000Z' })
          return json([])
        }),
      )
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ThreadView run={run('waiting')} thread={reduceThread(EVENTS)} />
            <Toaster />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const commentWrites = () =>
        sent
          .filter((r) => r.method === 'PUT' && r.path === '/api/v1/runs/r1/drafts/diff-comments')
          .map((r) => (r.body as { text: string }).text)
      const posted = () => sent.find((r) => r.method === 'POST' && r.path === '/api/v1/runs/r1/messages')?.body as
        | { text: string }
        | undefined
      const composer = () => screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
      const sendButton = () =>
        composer().closest('[data-slot="composer"]')!.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
      return { commentWrites, posted, composer, sendButton }
    }

    /**
     * Self-review: comments left on the Changes tab are draft items in the composer (one chip
     * each), are a sendable message on their own, ride the reply as one review block, and are
     * dropped from the draft store once it landed.
     */
    it('sends the diff comments drafted on the Changes tab with the next message', async () => {
      const { commentWrites, posted, sendButton } = withDiffCommentDraft(ok)

      const chip = await screen.findByText('page.tsx +11')
      expect(chip.closest('[data-slot="composer"]')).not.toBeNull()
      expect(screen.getByText('util.ts −4')).not.toBeNull()
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      fireEvent.click(sendButton())

      await waitFor(() =>
        expect(posted()?.text).toContain('`src/app/page.tsx` line 11:\n\n  ```\n  import {\n  ```\n\n  use the shared import'),
      )
      expect(posted()?.text).toContain('`src/lib/util.ts` line 4 (removed line):')
      await waitFor(() => expect(screen.queryByText('page.tsx +11')).toBeNull())
      await waitFor(() => expect(commentWrites()).toContain(''))
    })

    it('keeps the diff comments when the send is rejected', async () => {
      const { commentWrites, posted, sendButton } = withDiffCommentDraft(
        () => new Response(JSON.stringify({ error: 'session gone' }), { status: 500, headers: { 'content-type': 'application/json' } }),
      )
      await screen.findByText('page.tsx +11')
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()).toBeDefined())
      await waitFor(() => expect(sendButton().disabled).toBe(false))
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    it('never folds the diff comments into an Alt quick reply', async () => {
      const { commentWrites, posted } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.keyDown(window, { code: 'KeyC', key: 'c', altKey: true })

      await waitFor(() => expect(posted()).toMatchObject({ text: 'Continue.' }))
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    /** A backend's own command takes what follows it as ARGUMENTS — appended comments would be
     *  swallowed by it and then cleared as though the agent had read them. */
    it('keeps the diff comments out of a backend slash command, and says so', async () => {
      const { commentWrites, posted, composer, sendButton } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.change(composer(), { target: { value: '/compact' } })
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()).toMatchObject({ text: '/compact' }))
      expect(await screen.findByText(/Diff comments kept — \/compact is a command/)).not.toBeNull()
      expect(screen.getByText('page.tsx +11')).not.toBeNull()
      expect(commentWrites()).toEqual([])
    })

    it('lets the diff comments ride a registry skill, which the server expands', async () => {
      const { commentWrites, posted, composer, sendButton } = withDiffCommentDraft(ok, [{ name: 'fix-review' }])
      await screen.findByText('page.tsx +11')
      await waitFor(() => expect(document.querySelector('[data-slot="composer"]')).not.toBeNull())
      await new Promise((resolve) => setTimeout(resolve, 50))

      fireEvent.change(composer(), { target: { value: '/fix-review please' } })
      fireEvent.click(sendButton())

      await waitFor(() => expect(posted()?.text.startsWith('/fix-review please\n\nReview comments on the diff:')).toBe(true))
      await waitFor(() => expect(commentWrites()).toContain(''))
    })

    it('drops one comment from its chip and keeps the others; the last one empties the stored list', async () => {
      const { commentWrites } = withDiffCommentDraft(ok)
      await screen.findByText('page.tsx +11')

      fireEvent.click(screen.getByRole('button', { name: 'Remove comment on page.tsx line 11' }))
      expect(screen.queryByText('page.tsx +11')).toBeNull()
      expect(screen.getByText('util.ts −4')).not.toBeNull()
      await waitFor(() => expect(commentWrites().length).toBeGreaterThan(0))
      expect(JSON.parse(commentWrites().at(-1)!)).toEqual([DIFF_COMMENTS[1]])

      fireEvent.click(screen.getByRole('button', { name: 'Remove comment on util.ts removed line 4' }))
      await waitFor(() => expect(commentWrites().at(-1)).toBe(''))
    })

  })
})
