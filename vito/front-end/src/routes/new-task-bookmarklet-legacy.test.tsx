import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { installNewTaskHooks, requests, serve, renderNewTask, textarea, sourcePill, location, pillReady } from './new-task-test-helpers'

installNewTaskHooks()

/**
 * The /new screen against a mocked API: picker data flows (runner hidden on single-backend
 * hosts, model presets switching per runner, variants gated on git), the EXACT submit bodies
 * (workflow vs skill vs variants — the wire contract with POST /api/v1/runs), lastTask
 * persistence, draft survival across unmounts, ?skill/?ref prefill, and the suggested chips.
 */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

describe('bookmarklet auto-start', () => {
  it('ref only (no skill) + valid key → quick-task, exactly like legacy', async () => {
    serve()
    renderNewTask('/new?ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('the legacy `task` alias for ref still auto-starts', async () => {
    serve()
    renderNewTask('/new?task=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([{ task: 'hello', workflow: 'quick-task' }])
  })

  it('an unknown skill with a valid key STILL starts (legacy never validated it client-side)', async () => {
    serve()
    renderNewTask('/new?skill=ghost&ref=hello&auto=1&key=k-real')
    await waitFor(() => expect(screen.queryByTestId('elsewhere')).not.toBeNull())
    expect(runsPosted().map((r) => r.body)).toEqual([
      { task: 'hello', steps: [{ id: 'task', name: 'ghost', skill: 'ghost', prompt: '{{task}}' }] },
    ])
  })

  it('wrong key + auto=1 → blocked: prefill, a toast, focus on Start, no run, key never rendered', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')

    expect(keyFetched()).toBe(true)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start task' })),
    )
  })

  it('missing key + auto=1 → the same blocked path', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1')
    await pillReady('deploy')
    await screen.findByText('Auto-start blocked (bad key) — review and press Start')
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
  })

  it('valid key WITHOUT auto=1 → prefill + toast, the key is not even fetched', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&key=k-real')
    await pillReady('deploy')
    await screen.findByText('Prefilled from link — review and press Start')
    expect(keyFetched()).toBe(false)
    expect(runsPosted()).toHaveLength(0)
    expect(textarea().value).toBe('hello')
    expect(document.body.textContent).not.toContain('k-real')
  })

  it('the generic launcher link (auto=0&key=&ref=, no skill) prefills — never starts', async () => {
    serve()
    renderNewTask('/new?auto=0&key=k-real&ref=hello')
    await pillReady()
    await screen.findByText('Prefilled from link — review and press Start')
    expect(textarea().value).toBe('hello')
    expect(runsPosted()).toHaveLength(0)
    expect(keyFetched()).toBe(false)
  })

  it('an unknown skill on the prefill path → honest toast + the legacy quick-task embedding', async () => {
    serve()
    renderNewTask('/new?skill=ghost&ref=hello')
    await screen.findByText('Unknown skill "ghost" — prefilled for quick-task; review and press Start')
    expect(textarea().value).toBe('Use the "ghost" skill on: hello')
    await pillReady()
    expect(sourcePill().getAttribute('data-source-kind')).toBe('none')
    expect(runsPosted()).toHaveLength(0)
  })

  it('a failed unattended POST falls back to the prefilled composer with the reason', async () => {
    serve({ createRun: { error: 'boom' }, createRunStatus: 500 })
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=k-real')
    await screen.findByText('Auto-start failed: boom — review and press Start')
    expect(runsPosted()).toHaveLength(1)
    expect(textarea().value).toBe('hello')
    expect(location()).toBe('/new')
  })

  it('cleans the sensitive params from the URL immediately (legacy history.replaceState)', async () => {
    serve()
    renderNewTask('/new?skill=deploy&ref=hello&auto=1&key=wrong')
    await waitFor(() => expect(location()).toBe('/new'))
  })

  it('cleans the URL on plain prefill links too', async () => {
    serve()
    renderNewTask('/new?ref=hello')
    await waitFor(() => expect(location()).toBe('/new'))
  })
})
