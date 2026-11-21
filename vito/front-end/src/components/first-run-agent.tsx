import { LoaderCircleIcon } from 'lucide-react'
import * as React from 'react'
import { useAgentSetup, useConnectAgentAccount, useProviderStatus, useRefreshProviderStatus } from '@/api/queries'
import type { AgentSetupState, ProviderId } from '@open-mercato/cezar-api-client'
import { AgentSetupList, agentSetupHeading } from '@/components/agent-setup'
import { useOnboardingWrite } from '@/components/onboarding-kit'
import { Button } from '@/components/ui/button'
import { agentSetupRows } from '@/lib/onboarding'
import { agentSetupListRows } from '@/lib/agent-setup'
import { Link } from '@/lib/project-router'
import { Page, quiet, Steps } from '@/components/first-run-shared'
import { CommandBox } from '@/components/first-run-github-signin'

/** Set the agent up here when this cockpit can open a terminal on the user's machine; otherwise the
 *  commands to run elsewhere. Blank until the answer is in, like the rest of the first run. */
export function AgentStep() {
  const setup = useAgentSetup()
  if (setup.isPending) return null
  return setup.data?.available ? <SetUpAgentHere setup={setup.data} /> : <SignInToAgent />
}

function SetUpAgentHere({ setup }: { setup: Extract<AgentSetupState, { available: true }> }) {
  const providers = useProviderStatus()
  const refresh = useRefreshProviderStatus()
  const write = useOnboardingWrite()
  const nothingToOffer = agentSetupListRows(setup, providers.data).length === 0
  return (
    <Page
      title={agentSetupHeading(setup, providers.data)}
      slot="sign-in"
      step="agent"
      why="cezar installs the coding agent and signs you in, right here. No API key needed."
    >
      {nothingToOffer ? (
        <div data-slot="agents-off" className="mt-7 flex w-full flex-col gap-3 rounded-xl border border-border bg-card p-4 text-left sm:flex-row sm:items-center sm:justify-between">
          <span className="text-body text-foreground">All agents are turned off.</span>
          <Button asChild size="sm" className="font-normal">
            <Link to="/settings/agents#providers">Turn one on</Link>
          </Button>
        </div>
      ) : (
        <AgentSetupList setup={setup} status={providers.data} />
      )}
      <div className="mt-7 flex flex-wrap justify-center gap-5">
        <button type="button" onClick={() => refresh.mutate()} disabled={refresh.isPending} className={quiet}>
          {refresh.isPending ? 'Checking…' : 'Check again'}
        </button>
        <Link to="/settings/agents" className={quiet}>
          Other agents
        </Link>
        <button type="button" onClick={() => write({ agentCheckSkipped: true })} className={quiet}>
          Continue anyway
        </button>
      </div>
    </Page>
  )
}

function SignInToAgent() {
  const providers = useProviderStatus()
  const refresh = useRefreshProviderStatus()
  const connect = useConnectAgentAccount()
  const write = useOnboardingWrite()
  const rows = agentSetupRows(providers.data)
  const [waitingFor, setWaitingFor] = React.useState<ProviderId | null>(null)
  const [fallback, setFallback] = React.useState<{ provider: ProviderId; message: string } | null>(null)
  const refreshMutate = refresh.mutate
  React.useEffect(() => {
    const timer = window.setInterval(() => refreshMutate(), SIGN_IN_IDLE_POLL_MS)
    return () => window.clearInterval(timer)
  }, [refreshMutate])
  React.useEffect(() => {
    if (!waitingFor) return
    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      if (ticks > SIGN_IN_POLL_TICKS) {
        window.clearInterval(timer)
        setWaitingFor(null)
        return
      }
      refreshMutate()
    }, SIGN_IN_POLL_MS)
    return () => window.clearInterval(timer)
  }, [waitingFor, refreshMutate])
  const signIn = (provider: ProviderId) => {
    setFallback(null)
    connect.mutate(
      { provider },
      {
        onSuccess: (result) => {
          if (result.opened) setWaitingFor(provider)
          else refreshMutate()
        },
        onError: (error: Error) => setFallback({ provider, message: error.message }),
      },
    )
  }
  return (
    <Page title="Sign in to an agent" slot="sign-in" step="agent" why="cezar runs the coding agent you already use. No API key needed.">
      <div className="mt-7 flex w-full flex-col gap-3 text-left">
        {}
        {rows.length === 0 ? (
          <div data-slot="agents-off" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-body text-foreground">All agents are turned off.</span>
            <Button asChild size="sm" className="font-normal">
              <Link to="/settings/agents#providers">Turn one on</Link>
            </Button>
          </div>
        ) : null}
        {rows.map((row) => {
          const waiting = waitingFor === row.provider
          const failed = fallback?.provider === row.provider ? fallback.message : null
          return (
            <div key={row.provider} data-slot="agent-row" data-state={row.state} className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <div className="text-lead text-foreground">{row.label}</div>
                  <div className="text-ui text-muted-foreground">
                    {waiting ? 'Finish in Terminal' : row.state === 'missing' ? 'Not installed' : 'Installed, not signed in'}
                  </div>
                </div>
                {row.state === 'signed-out' ? (
                  waiting ? (
                    <LoaderCircleIcon className="size-4 shrink-0 text-violet motion-safe:animate-spin" aria-label="Waiting for sign-in" />
                  ) : (
                    <Button className="font-normal" onClick={() => signIn(row.provider)} disabled={connect.isPending}>
                      Sign in
                    </Button>
                  )
                ) : null}
              </div>
              {row.state === 'signed-out' && !waiting && !failed ? (
                <p className="mt-3 text-ui text-soft-foreground">Opens the login in Terminal.</p>
              ) : null}
              {waiting ? <p className="mt-3 text-ui text-soft-foreground">This page continues by itself.</p> : null}
              {failed ? (
                <div className="mt-3 flex flex-col gap-3">
                  <p className="text-ui text-muted-foreground">{failed}</p>
                  <Steps>
                    <li>
                      <span className="text-foreground">Open Terminal and paste:</span>
                      <div className="mt-2">
                        <CommandBox command={row.command} />
                      </div>
                    </li>
                    <li>Come back. cezar checks by itself.</li>
                  </Steps>
                </div>
              ) : null}
              {row.state === 'missing' ? (
                <div className="mt-3 flex flex-col gap-3">
                  <Steps>
                    <li>
                      <span className="text-foreground">Open Terminal and paste:</span>
                      <div className="mt-2">
                        <CommandBox command={row.command} />
                      </div>
                    </li>
                    <li>
                      <span className="text-foreground">Then sign in:</span>
                      <div className="mt-2">
                        <CommandBox command={row.login} />
                      </div>
                    </li>
                    <li>Come back. cezar checks by itself.</li>
                  </Steps>
                  <p className="text-label text-soft-foreground">
                    Needs Node.js.{' '}
                    <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer" className="text-violet hover:underline">
                      Get it
                    </a>
                  </p>
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
      <div className="mt-7 flex flex-wrap justify-center gap-5">
        <button type="button" onClick={() => refreshMutate()} disabled={refresh.isPending} className={quiet}>
          {refresh.isPending ? 'Checking…' : 'Check again'}
        </button>
        <Link to="/settings/agents" className={quiet}>
          Other agents
        </Link>
        <button type="button" onClick={() => write({ agentCheckSkipped: true })} className={quiet}>
          Continue anyway
        </button>
      </div>
    </Page>
  )
}

const SIGN_IN_POLL_MS = 3_000
const SIGN_IN_IDLE_POLL_MS = 10_000
const SIGN_IN_POLL_TICKS = 60
