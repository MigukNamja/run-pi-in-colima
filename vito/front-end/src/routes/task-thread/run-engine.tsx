import { useAgentProfiles, useConfig, useRunnerModels } from '@/api/queries'
import { DEFAULT_AGENT_ACCOUNT_ID, type ApiRun } from '@open-mercato/cezar-api-client'
import { chipClass } from '@/components/chip'
import { modelsForRunner } from '@/routes/new-task-form'
import { cn } from '@/lib/utils'
import { requestedToActual, runActualModel } from '@/lib/actual-model'

/**
 * Which agent, account and model a run is ON — the one resolution the header's agent badge and
 * the composer's read-only engine chip both read, so the two can never name different engines.
 */
export function useRunEngine(run: ApiRun, reportedModel?: string) {
  const config = useConfig()
  const profiles = useAgentProfiles()
  const runner = run.runner ?? config.data?.defaultRunner ?? 'claude'
  const model = run.model ?? 'auto'
  const accountId = [...run.steps].reverse().find((step) => step.profileId)?.profileId
  const account = accountId === undefined
    ? undefined
    : accountId === DEFAULT_AGENT_ACCOUNT_ID
      ? 'default'
      : profiles.data?.profiles.find((p) => p.id === accountId)?.label ?? `${accountId} (removed)`
  const identity = run.modelIdentity && run.modelIdentity !== model ? run.modelIdentity : undefined
  const actualModel = runActualModel(run, reportedModel)
  const modelLabel = requestedToActual(model || 'auto', actualModel)
  const summary = [runner, account, modelLabel].filter(Boolean).join(' · ')
  return { runner, account, model, actualModel, modelLabel, identity, summary }
}

/**
 * The composer's `agent · model` chip while there is nothing to pick: a live session cannot change
 * engine mid-turn, and a closed run with no session has nothing to reopen. The same shape as the
 * editable chip (`follow-up-engine.tsx`) in its read-only form, so the chat box always says which
 * agent and model it is talking to — and the editable one simply takes its place once a Continue
 * can choose.
 */
export function RunEnginePills({ run }: { run: ApiRun }) {
  const engine = useRunEngine(run)
  const catalog = useRunnerModels(engine.runner)
  const models = modelsForRunner(engine.runner, catalog.data, [run.model])
  const modelLabel = models.find((preset) => preset.id === engine.model)?.label ?? engine.model
  const hint = 'The session’s engine — pick another when you continue it'
  const servedAs = engine.actualModel ?? engine.identity
  return (
    <span
      data-slot="run-engine"
      title={servedAs ? `${hint} (served as ${servedAs})` : hint}
      className={cn(chipClass, 'cursor-default hover:bg-card hover:text-muted-foreground')}
    >
      <span data-slot="run-engine-runner" aria-label="Agent">
        {engine.account && engine.account !== 'default' ? `${engine.runner} · ${engine.account}` : engine.runner}
      </span>
      <span aria-hidden="true" className="text-soft-foreground">·</span>
      <span data-slot="run-engine-model" aria-label="Model">{modelLabel}</span>
    </span>
  )
}
