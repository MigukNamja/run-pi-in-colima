import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { type RunTab } from './run-header'
import { step, run, jsonResponse, stubFetch, renderHeader, renderGitTab, tooltipOf, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()

describe('meta line, tabs, pill and resume hint', () => {
  it('the agent badge reveals runner and model on click, reading "auto" when the model is unset', async () => {
    stubFetch()
    renderHeader(run('done', { runner: 'opencode' }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    fireEvent.pointerDown(within(meta).getByRole('button', { name: /Agent: opencode/ }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('runner: opencode')).not.toBeNull()
    expect(within(menu).getByText('model: auto')).not.toBeNull()
  })

  it('offers the next-continuation engine picker inside the existing agent badge', async () => {
    stubFetch()
    renderHeader(
      run('done', { runner: 'claude', model: 'sonnet' }),
      undefined,
      undefined,
      <button type="button" aria-label="Model">sonnet</button>,
    )

    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    fireEvent.pointerDown(within(meta).getByRole('button', { name: /Agent: claude/ }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Next continuation')).not.toBeNull()
    expect(within(menu).getByRole('button', { name: 'Model' }).textContent).toBe('sonnet')
  })

  it('keeps the historical badge read-only when no continuation picker is owned by the view', async () => {
    stubFetch()
    renderHeader(run('running', { runner: 'claude', model: 'sonnet' }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    fireEvent.pointerDown(within(meta).getByRole('button', { name: /Agent: claude/ }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Next continuation')).toBeNull()
  })

  it('a run with no explicit runner names the active project config default, not boot health', async () => {
    stubFetch({
      '/api/v1/health': () => jsonResponse({ defaultRunner: 'claude' }),
      '/api/v1/config': () => jsonResponse({ defaultRunner: 'codex', defaultModels: {} }),
    })
    renderHeader(run('done', { runner: undefined }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const badge = await within(meta).findByRole('button', { name: /Agent: codex, model auto/ })
    expect(badge.getAttribute('data-slot')).toBe('agent-badge')
  })

  /**
   * Which ACCOUNT a task ran under (spec 2026-07-29-agent-profiles). Read from the step that
   * actually spawned, never from the run's composer override or the project's current selection:
   * the override is absent whenever the run simply followed the project, and the selection can have
   * changed since — either would name an account this run may never have touched.
   */
  describe('the account a task ran under', () => {
    const withAccounts = (extra: Record<string, () => Response> = {}) => stubFetch({
      '/api/v1/workspace/agent-profiles': () => jsonResponse({
        editable: true,
        profileCapableProviders: ['claude', 'codex'],
        selections: {},
        defaults: {},
        profiles: [
          { id: 'default', provider: 'claude', label: 'Default', configDir: '~/.claude', path: '/home/u/.claude', exists: true, looksValid: true, isDefault: true, files: [] },
          { id: 'klaudiusz', provider: 'claude', label: 'Klaudiusz', configDir: '~/.claude-klaudiusz', path: '/home/u/.claude-klaudiusz', exists: true, looksValid: true, isDefault: false, files: [] },
        ],
      }),
      ...extra,
    })

    it('names the account the step recorded, by its label — visibly, not only on click', async () => {
      withAccounts()
      renderGitTab(run('done', {
        runner: 'claude',
        model: 'opus',
        steps: [step({ sessionId: 'sess-1', profileId: 'klaudiusz' })],
      }))
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      const badge = await within(meta).findByRole('button', { name: /Agent: claude, account Klaudiusz, model opus/ })
      expect(await tooltipOf(badge)).toBe('claude · Klaudiusz · opus')
    })

    it('prefers what RAN over what the composer asked for', async () => {
      withAccounts()
      renderHeader(run('done', {
        runner: 'claude',
        agentProfile: 'default',
        steps: [step({ sessionId: 'sess-1', profileId: 'klaudiusz' })],
      }))
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      await within(meta).findByRole('button', { name: /account Klaudiusz/ })
    })

    it('says nothing at all for a run from before accounts existed', async () => {
      withAccounts()
      renderHeader(run('done', { runner: 'claude', steps: [step({ sessionId: 'sess-1' })] }))
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      await within(meta).findByRole('button', { name: /Agent: claude, model auto/ })
      expect(meta.querySelector('[data-slot="agent-badge-account"]')).toBeNull()
    })

    it('still names an account that has since been removed', async () => {
      withAccounts()
      renderHeader(run('done', {
        runner: 'claude',
        steps: [step({ sessionId: 'sess-1', profileId: 'deleted-one' })],
      }))
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      await within(meta).findByRole('button', { name: /account deleted-one \(removed\)/ })
    })
  })

  describe('the canonical model identity (#546)', () => {
    /** Opens the agent badge's menu — `DropdownMenuContent` is not in the DOM until it does. */
    const openAgentMenu = async () => {
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      const badge = within(meta).getByRole('button', { name: /^Agent:/ })
      fireEvent.pointerDown(badge, { button: 0, ctrlKey: false, pointerType: 'mouse' })
      await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
      return document.querySelector('[role="menu"]') as HTMLElement
    }

    it('shows the provider/model the run actually resolved to', async () => {
      stubFetch()
      renderHeader(run('done', {
        runner: 'claude',
        model: 'opus',
        modelIdentity: 'anthropic/claude-opus-4-8',
      }))
      const menu = await openAgentMenu()
      expect(menu.querySelector('[data-slot="agent-badge-identity"]')?.textContent)
        .toBe('identity: anthropic/claude-opus-4-8')
      expect(menu.textContent).toContain('model: opus')
    })

    it('says nothing for a run from before the identity was recorded', async () => {
      stubFetch()
      renderHeader(run('done', { runner: 'claude', model: 'opus' }))
      const menu = await openAgentMenu()
      expect(menu.querySelector('[data-slot="agent-badge-identity"]')).toBeNull()
    })

    it('omits the line when it would only repeat the model', async () => {
      stubFetch()
      renderHeader(run('done', {
        runner: 'claude',
        model: 'anthropic/claude-opus-4-8',
        modelIdentity: 'anthropic/claude-opus-4-8',
      }))
      const menu = await openAgentMenu()
      expect(menu.querySelector('[data-slot="agent-badge-identity"]')).toBeNull()
      expect(menu.textContent).toContain('model: anthropic/claude-opus-4-8')
    })
  })

  it.each(['session', 'changes', 'notes'] as RunTab[])(
    'the %s tab shows the badge as an icon, with the engine in its tooltip',
    async (tab) => {
      stubFetch()
      renderHeader(run('running', { runner: 'claude', model: 'opus' }), undefined, undefined, undefined, tab)
      const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
      const badge = within(meta).getByRole('button', { name: /Agent: claude, model opus/ })
      expect(badge.textContent).toBe('')
      expect(await tooltipOf(badge)).toBe('claude · opus')
    },
  )

  it('a claude run still gets an agent badge — Claude is the default, not a hidden runner', () => {
    stubFetch()
    renderGitTab(run('done', { runner: 'claude' }))
    const meta = document.querySelector('[data-slot="run-meta"]') as HTMLElement
    const badge = within(meta).getByRole('button', { name: /Agent: claude, model auto/ })
    expect(badge.getAttribute('aria-label')).toBe('Agent: claude, model auto')
  })
})
