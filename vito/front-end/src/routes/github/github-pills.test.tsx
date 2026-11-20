import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PROVIDERS_MULTI } from './github-test-fixtures'
import { MULTI_BACKEND, SINGLE_BACKEND, health, jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, openDetail, pickPill, postedRun, rows, waitForAgentRunEnabled } from './github-test-ui'

installGithubHooks()

describe('the hand-to-agent backend pills (#401)', () => {
  it('a single-backend host hides the runner pill but still offers the model', async () => {
    stubFetch({ 'GET /api/v1/health': SINGLE_BACKEND })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()
  })

  it('an untouched cold-load panel posts the connected runner and no model', async () => {
    const sent = stubFetch()
    await openDetail()
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ workflow: 'quick-task' })
    expect((postedRun(sent) as { runner?: string }).runner).toBe('claude')
    expect((postedRun(sent) as { model?: string }).model).toBeUndefined()
  })

  it('sends the connected runner explicitly when provider status resolves before health', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': () => new Promise<Response>(() => {}),
    })
    await openDetail()
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'claude' })
  })

  it('a runner, model, and effort pick ride the POST alongside workflow routing', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': () => jsonResponse({ ...health(['claude', 'codex']), defaultRunner: 'codex' }),
      'GET /api/v1/config': () => jsonResponse({ defaultRunner: 'claude', defaultModels: {} }),
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_MULTI),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('runner-pill', 'codex')
    await pickPill('model-pill', 'gpt-future')
    await waitFor(() => expect(document.querySelector('[data-slot="effort-pill"]')).not.toBeNull())
    await pickPill('effort-pill', 'high')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({
      workflow: 'quick-task',
      runner: 'codex',
      model: 'gpt-future',
      reasoningEffort: 'high',
    })
  })

  it('switching backend resets the model pick — the presets are per runner', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': MULTI_BACKEND,
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_MULTI),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('model-pill', 'opus')
    await pickPill('runner-pill', 'codex')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'codex' })
    expect((postedRun(sent) as { model?: string }).model).toBeUndefined()
  })

  it('the pick survives switching to another issue (it is a way of working, not a property of one item)', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': MULTI_BACKEND,
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_MULTI),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('runner-pill', 'codex')

    fireEvent.click(rows().find((row) => row.dataset.number === '139')!)
    await waitFor(() =>
      expect(document.querySelector('[data-slot="gh-hand"]')).not.toBeNull(),
    )
    expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('codex')

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'codex' })
  })

  /**
   * The #906 regression. `defaultModels` is seeded server-side from the coding agent's OWN
   * settings file, so "never touched" is not a neutral state — it hands the choice to
   * `~/.claude/settings.json`. Before the fix the pick was plain route state, reset on every
   * mount, and an explicit `auto` therefore survived exactly until the next navigation: the user
   * re-picked auto forever and every run still went out pinned to the native model.
   */
  it('an explicitly picked auto survives a remount instead of reverting to the native default (#906)', async () => {
    const nativeDefault = () =>
      jsonResponse({ defaultRunner: 'claude', defaultModels: { claude: 'opus' } })
    stubFetch({ 'GET /api/v1/config': nativeDefault })
    await openDetail()

    await waitFor(() =>
      expect(document.querySelector('[data-slot="model-pill"]')?.textContent).toContain('opus'),
    )
    await pickPill('model-pill', 'auto')
    await waitFor(() =>
      expect(document.querySelector('[data-slot="model-pill"]')?.textContent).toContain('auto'),
    )

    cleanup()
    const sent = stubFetch({ 'GET /api/v1/config': nativeDefault })
    await openDetail()
    await waitFor(() =>
      expect(document.querySelector('[data-slot="model-pill"]')?.textContent).toContain('auto'),
    )

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))
    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).not.toHaveProperty('model')
  })
})
