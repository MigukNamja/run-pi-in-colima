import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Runner } from '@open-mercato/cezar-api-client'
import { PROVIDERS_MULTI } from './github-test-fixtures'
import { MULTI_BACKEND, SINGLE_BACKEND, jsonResponse, stubFetch } from './github-test-harness'
import { installGithubHooks, openDetail, pickPill, postedRun, rows, waitForAgentRunEnabled } from './github-test-ui'

installGithubHooks()

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

/**
 * The agent ACCOUNT on the hand-off (spec 2026-07-29-agent-profiles). #750 taught the /new
 * composer to list a runner's logins as rows of the runner pill and to post `agentProfile`; the
 * GitHub tab was the surface it missed, so a delegation here always ran on whatever the project's
 * selection resolved to. The endpoint (`POST /api/v1/runs`) already accepted the field.
 */
describe('the hand-to-agent agent account', () => {
  const agentProfiles = (profiles: unknown[], selections: unknown = {}) => () =>
    jsonResponse({
      editable: true,
      profiles,
      profileCapableProviders: ['claude', 'codex'],
      selections,
      defaults: {},
    })

  const login = (provider: Runner, id: string, label: string) => ({
    id,
    provider,
    label,
    configDir: `~/.${provider}-${id}`,
    path: `/home/u/.${provider}-${id}`,
    exists: true,
    looksValid: true,
    isDefault: id === 'default',
  })

  const TWO_CLAUDE_LOGINS = [
    login('claude', 'default', 'Default'),
    login('claude', 'klaudiusz', 'Klaudiusz'),
  ]

  it('lists a runner’s logins as rows once there is more than one', async () => {
    stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    fireEvent.pointerDown(document.querySelector('[data-slot="runner-pill"]')!)

    const menu = await screen.findByTestId('runner-pill-menu')
    await waitFor(() =>
      expect(
        within(menu).getAllByRole('menuitemradio').map((o) => o.textContent),
      ).toEqual(
        expect.arrayContaining([
          expect.stringContaining('claude · Default'),
          expect.stringContaining('claude · Klaudiusz'),
        ]),
      ),
    )
  })

  it('posts the picked account as agentProfile', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('runner-pill', 'claude · Klaudiusz')
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ workflow: 'quick-task', agentProfile: 'klaudiusz' })
  })

  /**
   * `'default'` is the discovered account named EXPLICITLY, which beats the project's selection
   * server-side — so it must ride the request, unlike an untouched pill. The project here selects
   * `klaudiusz`; picking the Default row is a real override and has to be sent to undo it.
   */
  it('sends the discovered account explicitly when it is picked over the project’s selection', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/repo': () => jsonResponse({ info: { root: '/repo' } }),
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS, {
        '/repo': { claude: 'klaudiusz' },
      }),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="runner-pill"]')?.textContent).toContain('Klaudiusz')
    await pickPill('runner-pill', 'claude · Default')
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ agentProfile: 'default' })
  })

  it('an untouched pill posts no agentProfile — the run follows the project’s selection', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/repo': () => jsonResponse({ info: { root: '/repo' } }),
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS, {
        '/repo': { claude: 'klaudiusz' },
      }),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await waitForAgentRunEnabled()
    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect('agentProfile' in (postedRun(sent) as object)).toBe(false)
  })

  /** Switching the AGENT must not carry the previous agent's login along — that would bill the
   *  wrong subscription. The model pin goes with it; the account does too. */
  it('drops the account when the agent changes', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': MULTI_BACKEND,
      'GET /api/v1/providers/status': () => jsonResponse(PROVIDERS_MULTI),
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('runner-pill', 'claude · Klaudiusz')
    await pickPill('runner-pill', 'codex')
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ runner: 'codex' })
    expect('agentProfile' in (postedRun(sent) as object)).toBe(false)
  })

  /** Changing only the ACCOUNT keeps the model pin: the catalog is identical across logins of
   *  the same runner, so there is nothing for a switch to invalidate. */
  it('keeps the model pin when only the account changes', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/workspace/agent-profiles': agentProfiles(TWO_CLAUDE_LOGINS),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="runner-pill"]')).not.toBeNull())
    await pickPill('model-pill', 'opus')
    await pickPill('runner-pill', 'claude · Klaudiusz')
    await waitForAgentRunEnabled()

    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect(postedRun(sent)).toMatchObject({ model: 'opus', agentProfile: 'klaudiusz' })
  })

  /**
   * The zero-config guard, and the one that passes both before and after this change: one runner
   * with one login must see no pill and send byte-for-byte the request it always sent.
   */
  it('a host with one runner and one login is unchanged — no pill, no agentProfile', async () => {
    const sent = stubFetch({
      'GET /api/v1/health': SINGLE_BACKEND,
      'GET /api/v1/workspace/agent-profiles': agentProfiles([login('claude', 'default', 'Default')]),
    })
    await openDetail()

    await waitFor(() => expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="runner-pill"]')).toBeNull()

    await waitForAgentRunEnabled()
    fireEvent.click(screen.getByRole('button', { name: /Run agent on this issue/ }))

    await waitFor(() => expect(postedRun(sent)).toBeDefined())
    expect('agentProfile' in (postedRun(sent) as object)).toBe(false)
  })
})
