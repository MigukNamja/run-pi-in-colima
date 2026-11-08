import { useAgentProfiles, useConfig, useRunnerModels } from '@/api/queries'
import { DEFAULT_AGENT_ACCOUNT_ID, type ApiRun } from '@open-mercato/cezar-api-client'
import { PickerPill } from '@/components/picker-pill'
import { modelsForRunner } from '@/routes/new-task-form'

/**
 * Which agent, account and model a run is ON — the one resolution the header's agent badge and
 * the composer's read-only engine pills both read, so the two can never name different engines.
 */
export function useRunEngine(run: ApiRun) {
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
  const summary = [runner, account, model].filter(Boolean).join(' · ')
  return { runner, account, model, identity, summary }
}

/**
 * The composer's engine pills while there is nothing to pick: a live session cannot change engine
 * mid-turn, and a closed run with no session has nothing to reopen. Same chips as the editable
 * follow-up pills (`follow-up-engine.tsx`) in their read-only form, so the chat box always says
 * which agent and model it is talking to — and the editable pair simply takes their place once a
 * Continue can choose.
 */
export function RunEnginePills({ run }: { run: ApiRun }) {
  const engine = useRunEngine(run)
  const catalog = useRunnerModels(engine.runner)
  const models = modelsForRunner(engine.runner, catalog.data, [run.model])
  const modelLabel = models.find((preset) => preset.id === engine.model)?.label ?? engine.model
  const hint = 'The session’s engine — pick another when you continue it'
  return (
    <div data-slot="run-engine" className="flex flex-wrap items-center gap-1.5">
      <PickerPill
        slot="run-engine-runner"
        ariaLabel="Agent"
        label={engine.account && engine.account !== 'default' ? `${engine.runner} · ${engine.account}` : engine.runner}
        value={engine.runner}
        options={[]}
        onPick={() => {}}
        readOnly
        hint={hint}
      />
      <PickerPill
        slot="run-engine-model"
        ariaLabel="Model"
        label={modelLabel}
        value={engine.model}
        options={[]}
        onPick={() => {}}
        readOnly
        hint={engine.identity ? `${hint} (served as ${engine.identity})` : hint}
      />
    </div>
  )
}
