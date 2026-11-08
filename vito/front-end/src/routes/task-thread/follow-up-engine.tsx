import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { hasAccountChoice, useAgentAccounts } from '@/api/agent-accounts'
import { continueRun } from '@/api/client'
import { queryKeys, useConfig, useRunnerModels } from '@/api/queries'
import { DEFAULT_AGENT_ACCOUNT_ID } from '@open-mercato/cezar-api-client'
import type { ApiRun, ContinueResponse, AttachmentEntry, Runner } from '@open-mercato/cezar-api-client'
import { PickerPill, RunnerPill } from '@/components/picker-pill'
import { ReasoningEffortPill } from '@/components/reasoning-effort-pill'
import {
  modelsForRunner,
  modelCatalogStatus,
  reasoningEffortsForModel,
  resolveReasoningEffort,
  resolveModel,
} from '@/routes/new-task-form'
import { useContinuationProvider } from './continuation-provider'
import { runActionFlags } from './run-actions'

/** What the thread needs to offer Continue from its composer. */
export interface ContinueAction {
  /** Is there a session to reopen at all? (`runActionFlags.continueRun` — the one gate every
   *  Continue entry point shares.) Everything else is inert when this is false. */
  available: boolean
  /** Whether provider discovery currently permits reopening the session. */
  canContinue: boolean
  /** Fixed recovery copy when no provider can continue the run. */
  reason?: string
  /** True while provider status is still loading. */
  providerPending: boolean
  /** The runner + model pills — which backend and model the reopened session runs on. */
  pills: ReactNode
  /**
   * Reopen the session, starting it on this prompt. An empty draft is the legacy one-click
   * Continue: the engine opens with its own "Continue.". REJECTS with the server's message
   * rather than toasting itself, so the composer can restore the draft it optimistically
   * cleared — nothing the user typed is lost to a 409. A retry passes the first attempt's
   * `idempotencyKey`, so a Continue that already landed is not continued twice.
   */
  continueWith: (text: string, images: AttachmentEntry[], idempotencyKey?: string) => Promise<ContinueResponse>
}

/**
 * The follow-up composer's Continue (#401): the same runner + model pills the /new composer
 * offers, so a follow-up can pick which backend and model reopen the session. The pills DEFAULT
 * to the run's current backend/model — untouched, the POST omits both and the server keeps the
 * run's engine (backward compat).
 *
 * A hook rather than a self-contained button, because the composer owns the draft: the prompt
 * the user typed and the engine they picked have to reach `POST /continue` in ONE request, and
 * the pills' state lives here.
 */
export function useContinueAction(run: ApiRun): ContinueAction {
  const queryClient = useQueryClient()
  const available = runActionFlags(run).continueRun
  const config = useConfig()
  const [pickedRunner, setPickedRunner] = useState<Runner | null>(null)
  const [pickedModel, setPickedModel] = useState<string | null>(null)
  const [pickedReasoningEffort, setPickedReasoningEffort] = useState<string | null>(null)
  const [pickedAccount, setPickedAccount] = useState<string | null>(null)

  const continuation = useContinuationProvider(run, pickedRunner)
  const { runners, canContinue, currentRunner, runner } = continuation
  const catalog = useRunnerModels(runner, available)
  const modelsLocked = config.data?.modelsLocked === true
  const runnerChanged = runner !== currentRunner
  const modelDefaults =
    !modelsLocked && !runnerChanged && run.model
      ? { ...config.data?.defaultModels, [runner]: run.model }
      : config.data?.defaultModels
  const effectivePickedModel = modelsLocked ? null : pickedModel
  const models = modelsForRunner(runner, catalog.data, [effectivePickedModel, modelDefaults?.[runner]])
  const model = resolveModel(effectivePickedModel, runner, modelDefaults, catalog.data)
  const carriedReasoningEffort = !runnerChanged
    ? [...run.steps].reverse().find((step) => step.sessionId)?.reasoningEffort ?? run.reasoningEffort
    : undefined
  const reasoningEfforts = reasoningEffortsForModel(runner, model, catalog.data)
  const reasoningEffort = resolveReasoningEffort(
    pickedReasoningEffort ?? carriedReasoningEffort ?? null,
    runner,
    model,
    catalog.data,
  )

  const { accounts, repoAccount } = useAgentAccounts()
  const runAccount =
    [...run.steps].reverse().find((step) => step.profileId)?.profileId
    ?? run.agentProfile
    ?? DEFAULT_AGENT_ACCOUNT_ID
  const accountDefaults = runnerChanged ? repoAccount : { ...repoAccount, [currentRunner]: runAccount }
  const account = accounts.some((choice) => choice.provider === runner && choice.id === pickedAccount)
    ? pickedAccount
    : null

  const mutation = useMutation({
    mutationFn: ({ text, images, idempotencyKey }: { text: string; images: AttachmentEntry[]; idempotencyKey?: string }) => {
      if (!canContinue) {
        return Promise.reject(new Error(continuation.reason ?? 'Connect an agent provider to continue.'))
      }
      return continueRun(run.id, {
        text: text.trim() ? text : undefined,
        images: images.length ? images : undefined,
        runner: continuation.runnerOverride,
        model: !modelsLocked && pickedModel !== null ? model : undefined,
        reasoningEffort:
          !modelsLocked && runner === 'codex' && pickedReasoningEffort !== null
            ? reasoningEffort
            : undefined,
        agentProfile: account ?? undefined,
        idempotencyKey,
      })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
  })

  return {
    available,
    canContinue,
    reason: continuation.reason,
    providerPending: continuation.providerPending,
    pills: (
      <div data-slot="follow-up-engine" className="flex flex-wrap items-center gap-1.5">
        {}
        {runners.length > 1 || runners.some((id) => hasAccountChoice(accounts, id)) ? (
          <RunnerPill
            runners={runners}
            value={runner}
            accounts={accounts}
            account={account}
            repoAccount={accountDefaults}
            onPick={(next, picked) => {
              setPickedAccount(picked)
              if (next !== runner) {
                setPickedRunner(next)
                setPickedModel(null)
                setPickedReasoningEffort(null)
              }
            }}
          />
        ) : null}
        <PickerPill
          slot="follow-up-model-pill"
          ariaLabel="Model"
          label={models.find((m) => m.id === model)?.label ?? 'auto'}
          value={model}
          readOnly={modelsLocked}
          disabledHint="Model selection is locked to native coding-agent settings."
          onPick={(next) => {
            setPickedModel(next)
            setPickedReasoningEffort('')
          }}
          options={models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }))}
          status={modelCatalogStatus(runner, catalog.data, catalog.isError)}
        />
        <ReasoningEffortPill
          runner={runner}
          model={model}
          value={reasoningEffort}
          options={reasoningEfforts}
          modelsLocked={modelsLocked}
          onPick={setPickedReasoningEffort}
        />
      </div>
    ),
    continueWith: (text, images, idempotencyKey) => mutation.mutateAsync({ text, images, idempotencyKey }),
  }
}
