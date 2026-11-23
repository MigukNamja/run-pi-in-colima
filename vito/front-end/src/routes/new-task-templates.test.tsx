import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { installNewTaskHooks, serve, renderNewTask, textarea, sourcePill, pillReady, startTask, postedBody } from './new-task-test-helpers'

installNewTaskHooks()

describe('prompt templates on the new-task composer', () => {
  const ASSIGNED = [
    { id: 'assigned', label: 'Fix rules', text: 'Follow the fix rules.', skills: ['om-fix'] },
    { id: 'manual', label: 'Manual', text: 'Never auto.' },
  ]

  const templateTrigger = () => screen.getByRole('button', { name: 'Insert a prompt template' })
  const option = (id: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-option"][data-template="${id}"]`)

  const pickSource = async (ref: string) => {
    fireEvent.click(sourcePill())
    await screen.findByPlaceholderText('search skills & workflows…')
    fireEvent.click(document.querySelector(`[data-slot="source-option"][data-source-ref="${ref}"]`)!)
  }

  it('the trigger is icon-only here — the footer pill row is already full', async () => {
    serve()
    renderNewTask()
    await pillReady()

    expect(templateTrigger().textContent).toBe('')
    expect(templateTrigger().querySelector('svg')).not.toBeNull()
  })

  it('inserts a template into the composer draft at the caret', async () => {
    serve()
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'Ship it' } })
    fireEvent.click(templateTrigger())
    await waitFor(() => expect(option('add-tests')).not.toBeNull())
    fireEvent.click(option('add-tests')!)

    await waitFor(() =>
      expect(textarea().value).toBe('Ship it\n\nAlso add or update tests covering this change.'),
    )
  })

  it('picking a skill auto-applies the templates assigned to it into an empty composer', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))
  })

  it('switching to a skill with nothing assigned takes the auto-applied text back out', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await pickSource('deploy')
    await waitFor(() => expect(textarea().value).toBe(''))
  })

  it('NEVER overwrites a draft the user already typed', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    fireEvent.change(textarea(), { target: { value: 'my own words' } })
    await pickSource('om-fix')

    await waitFor(() => expect(sourcePill().textContent).toContain('om-fix'))
    expect(textarea().value).toBe('my own words')
  })

  it('a workflow never auto-applies — assignment is a skill concept', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('fix-and-verify')
    await waitFor(() => expect(sourcePill().textContent).toContain('fix-and-verify'))
    expect(textarea().value).toBe('')
  })

  it('the auto-applied text is what actually gets submitted', async () => {
    serve({ uiState: { promptTemplates: ASSIGNED } })
    renderNewTask()
    await pillReady()

    await pickSource('om-fix')
    await waitFor(() => expect(textarea().value).toBe('Follow the fix rules.'))

    await startTask()
    expect(postedBody()).toMatchObject({
      task: 'Follow the fix rules.',
      steps: [{ id: 'task', name: 'om-fix', skill: 'om-fix', prompt: '{{task}}' }],
    })
  })
})

/** One extra Claude login beside the discovered defaults. */
const ACCOUNTS: AgentProfilesResponse = {
  defaults: {},
  editable: true,
  profileCapableProviders: ['claude', 'codex'],
  selections: {},
  profiles: [
    {
      id: 'default',
      provider: 'claude',
      label: 'Default',
      configDir: '/home/u/.claude',
      path: '/home/u/.claude',
      exists: true,
      looksValid: true,
      isDefault: true,
      status: { provider: 'claude', status: 'connected' },
      files: [],
    },
    {
      id: 'klaudiusz',
      provider: 'claude',
      label: 'Klaudiusz',
      configDir: '~/.claude-klaudiusz',
      path: '/home/u/.claude-klaudiusz',
      exists: true,
      looksValid: true,
      isDefault: false,
      status: { provider: 'claude', status: 'connected', profileId: 'work' },
      files: [],
    },
  ],
}

/** The one pill that now carries both: which agent, and which of that agent's logins. */
const runnerPill = () => document.querySelector('[data-slot="runner-pill"]') as HTMLElement | null

/** Open a PickerPill and click the option whose label contains `match`. */
const pickFrom = async (pill: HTMLElement, match: string) => {
  fireEvent.pointerDown(pill)
  const options = await screen.findAllByRole('menuitemradio')
  fireEvent.click(options.find((o) => o.textContent?.includes(match)) as HTMLElement)
}

/**
 * The account lives INSIDE the runner pill (spec 2026-07-29-agent-profiles): "which agent" and
 * "which of my logins for that agent" are one decision, and the composer row already carries six
 * pills. The account defaults to whatever the repo is set to and is overridable per task.
 */
describe('the composer runner pill carries the account', () => {
  it('adds nothing when no second login exists — the zero-config composer is unchanged', async () => {
    serve({
      agentProfiles: { ...ACCOUNTS, profiles: ACCOUNTS.profiles.filter((p: (typeof ACCOUNTS)['profiles'][number]) => p.isDefault) },
    })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(document.querySelector('[data-slot="model-pill"]')).not.toBeNull())
    expect(runnerPill()).toBeNull()
    expect(document.querySelector('[data-slot="account-pill"]')).toBeNull()
  })

  it('lists every agent-and-login as ONE flat row, on a single-runner host too', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    fireEvent.pointerDown(runnerPill()!)
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' '))).toEqual([
      'claude · Default/home/u/.claude'.replace(/\s+/g, ' '),
      'claude · Klaudiusz~/.claude-klaudiusz'.replace(/\s+/g, ' '),
    ])
    expect(options[1]?.textContent).toContain('~/.claude-klaudiusz')
  })

  it('starts on the account the repo is set to, without the user picking anything', async () => {
    serve({
      agentProfiles: { ...ACCOUNTS, selections: { '/repo': { claude: 'klaudiusz' } } },
    })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })

  it('sends `default` explicitly when the repo points elsewhere — not an absent key', async () => {
    serve({
      agentProfiles: { ...ACCOUNTS, selections: { '/repo': { claude: 'klaudiusz' } } },
    })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))

    await pickFrom(runnerPill()!, 'Default')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()

    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
  })

  it('sends the picked account on the wire', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()

    expect(postedBody()).toMatchObject({ agentProfile: 'klaudiusz' })
  })

  it('sends NOTHING when the repo default is left alone', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })

  it('switches back to the discovered account after picking another', async () => {
    serve({ agentProfiles: ACCOUNTS })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Klaudiusz'))
    await pickFrom(runnerPill()!, 'Default')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('claude · Default'))

    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    expect(postedBody()).toMatchObject({ agentProfile: 'default' })
  })

  describe('a signed-out selected account', () => {
    const SIGNED_OUT_MESSAGE =
      'Claude Code account "Klaudiusz" is not signed in. Sign it in under Settings → Agents → Accounts, or choose another account for this task.'
    const signedOut = (): AgentProfilesResponse => ({
      ...ACCOUNTS,
      selections: { '/repo': { claude: 'klaudiusz' } },
      profiles: ACCOUNTS.profiles.map((profile: (typeof ACCOUNTS)['profiles'][number]) =>
        profile.isDefault ? profile : { ...profile, status: { provider: 'claude', status: 'disconnected', profileId: 'klaudiusz' } }),
    })

    it('says so before Start, and does not post a run the server would refuse', async () => {
      serve({ agentProfiles: signedOut(), accountStatus: { klaudiusz: 'disconnected' } })
      renderNewTask()
      await pillReady()
      const alert = await waitFor(() => {
        const node = document.querySelector('[data-slot="account-signed-out"]')
        expect(node).not.toBeNull()
        return node as HTMLElement
      })
      expect(alert.textContent).toContain(SIGNED_OUT_MESSAGE)
      expect(within(alert).getByRole('link', { name: 'Agent accounts' }).getAttribute('href')).toBe('/settings/global/accounts')

      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
      await waitFor(() => expect(requests.some((r) => r.url.endsWith('/klaudiusz/status?refresh=1'))).toBe(true))
      await screen.findAllByText(SIGNED_OUT_MESSAGE)
      expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/runs')).toBe(false)
      expect(textarea().value).toBe('do the thing')
    })

    it('starts once the fresh probe finds the account signed in — a terminal login is honoured', async () => {
      const accountStatus: Record<string, 'connected' | 'disconnected'> = { klaudiusz: 'disconnected' }
      serve({ agentProfiles: signedOut(), accountStatus })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(document.querySelector('[data-slot="account-signed-out"]')).not.toBeNull())

      accountStatus.klaudiusz = 'connected'
      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      await startTask()
      expect(postedBody()).not.toHaveProperty('agentProfile')
    })

    it('never blocks on the listing alone — its cached status can be arbitrarily old', async () => {
      serve({ agentProfiles: signedOut(), accountStatus: { klaudiusz: 'connected' } })
      renderNewTask()
      await pillReady()
      await waitFor(() => expect(requests.some((r) => r.url.endsWith('/klaudiusz/status'))).toBe(true))

      fireEvent.change(textarea(), { target: { value: 'do the thing' } })
      await startTask()
      expect(document.querySelector('[data-slot="account-signed-out"]')).toBeNull()
    })
  })

  it('drops an account belonging to another runner when the runner switches', async () => {
    serve({ agentProfiles: ACCOUNTS, health: HEALTH_MULTI, providerStatus: PROVIDERS_MULTI })
    renderNewTask()
    await pillReady()
    await waitFor(() => expect(runnerPill()).not.toBeNull())

    await pickFrom(runnerPill()!, 'Klaudiusz')
    await waitFor(() => expect(runnerPill()?.textContent).toContain('Klaudiusz'))

    await pickFrom(runnerPill()!, 'codex')

    await waitFor(() => expect(runnerPill()?.textContent?.trim()).toBe('codex'))
    fireEvent.change(textarea(), { target: { value: 'do the thing' } })
    await startTask()
    expect(postedBody()).not.toHaveProperty('agentProfile')
  })
})
