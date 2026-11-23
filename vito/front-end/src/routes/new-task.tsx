import { previewSettingsKey, StartTimePopover, useStartTimePicker, type StartChoice } from '@/components/start-time-picker'
import { ApiError, createDeferredStart } from '@/api/client'
import { deferredCreateInputSchema } from '@open-mercato/cezar-api-client'
import { markScheduledTasks } from '@/lib/scheduled-tasks-gate'
import { automationsQueryKey } from './automations/use-automations'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CheckIcon,
  Clock3Icon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderOpenIcon,
  GitCommitHorizontalIcon,
  SquareIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router'

import { Link, useNavigate } from '@/lib/project-router'

import { createRun, getLaunchKey, putConfig, putUiState } from '@/api/client'
import { useProjectScope } from '@/api/project-scope-context'
import {
  queryKeys,
  useConfig,
  useHealth,
  useProviderStatus,
  useProjects,
  useRepo,
  useRunnerModels,
  useSkills,
  useUiState,
  useWorkspaceConfig,
  useWorkspaceUiState,
  useWorkflows,
} from '@/api/queries'
import {
  type AttachmentEntry,
  type DispatchIntent,
  type DeferredCreateInput,
  type ProjectListEntry,
  type RepoResponse,
} from '@open-mercato/cezar-api-client'
import { TwinkleBackdrop } from '@/components/centered-state'
import { Composer, type ComposerHandle } from '@/components/composer/composer'
import type { ComposerOptionRow } from '@/components/composer/composer-options'
import { ComposerTips } from '@/components/composer-tips'
import { DispatchToggle } from '@/components/dispatch-toggle'
import { ghostChip, useOnboardingWrite } from '@/components/onboarding-kit'
import { PickerPill, chevron, chipClass, modelPillClass } from '@/components/picker-pill'
import { PromptTemplateMenu } from '@/components/prompt-template-menu'
import { ReasoningEffortPill, reasoningEffortOffered } from '@/components/reasoning-effort-pill'
import { SourcePill } from '@/components/source-pill'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import {
  autoApplyText,
  availablePromptTemplates,
  normalizePromptTemplates,
  resolveAutoApply,
} from '@/lib/prompt-templates'
import { markTipSeen } from '@/lib/composer-tips'
import {
  bumpSkillUsage,
  orderSkillsByUsage,
} from '@/lib/skills'
import { cn } from '@/lib/utils'
import { providerStatusFor, usableRunners } from '@/lib/provider-status'

import {
  bookmarkletRunBody,
  deepLinkToast,
  unknownSkillPrefillText,
  type DeepLinkNotice,
} from './new-task-autostart'
import {
  clearStartedDraft,
  autoLandsUnreviewed,
  composerOptionsSummary,
  composerRunModeNote,
  explicitWorktreeFor,
  handOffComposition,
  readAttachments,
  readDraft,
  resetDraftOptions,
  resolveComposerRunMode,
  type ComposerRunModeInput,
  writeAttachments,
  writeDraft,
  type NewTaskDraft,
} from './new-task-draft'
import {
  RUNNERS,
  buildCreateRunBody,
  modelsForRunner,
  modelCatalogStatus,
  pushRecentSource,
  reasoningEffortsForModel,
  resolveReasoningEffort,
  resolveModel,
  looksLikeQuestion,
  projectDefaultSource,
  resolveSource,
  startedRunPath,
  type TaskSource,
} from './new-task-form'
import { parseNewTaskParams } from './new-task-params'
import { trackMessageSent, trackTaskScheduled } from '@/lib/telemetry'

const pendingSchedules = new Map<string, DeferredCreateInput>()
function scheduleRecoveryKey(projectId: string | null) {
  return `cez-pending-schedule:${projectId ?? 'default'}`
}
function readScheduleRecovery(key: string): DeferredCreateInput | null {
  const cached = pendingSchedules.get(key)
  if (cached) return cached
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (deferredCreateInputSchema.safeParse(stored).success) return stored as DeferredCreateInput
  } catch {  }
  return null
}
function saveScheduleRecovery(key: string, request: DeferredCreateInput | null) {
  if (request) pendingSchedules.set(key, request)
  else pendingSchedules.delete(key)
  try {
    if (request) sessionStorage.setItem(key, JSON.stringify(request))
    else sessionStorage.removeItem(key)
  } catch {  }
}

/** The last segment of a repo path — the project's name when the registry has not answered. */
function basename(path: string | undefined): string | undefined {
  const last = path?.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return last || undefined
}

/**
 * `/new` — the full-screen new-task hero (spec §"New task (full-screen, #386)"), in the
 * onboarding grammar since spec 2026-10-26-first-run-onboarding § Composer: a large light title
 * on a plain surface, the composer card asking ONE question (design Proposal 5): the prompt,
 * then one row of three value pills — where it runs, what runs, who runs it — and everything
 * else behind "Options ⌄", remembered per project; the suggestion chips of the welcome page
 * underneath, and one or two composer tips per visit.
 * This route also owns the saved-bookmarklet contract (spec 011, BACKWARD_COMPATIBILITY.md):
 * a full document load of `/new?skill=&ref=&auto=1&key=` auto-starts a run unattended when the
 * key matches `GET /api/launch-key`, and only prefills otherwise — `handleDeepLink()` in
 * web/app.js, verbatim (see new-task-autostart.ts for the verified semantics).
 */
export function NewTaskRoute() {
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { projectId: urlProjectId } = useParams()
  const draftProjectId = useProjectScope().projectId
  const projects = useProjects()

  const [deepLink] = useState(() => parseNewTaskParams(search))
  const [requestedRunner] = useState(() => RUNNERS.find((entry) => entry.id === search.get('runner'))?.id)

  const health = useHealth()
  const workflows = useWorkflows()
  const skills = useSkills()
  const repo = useRepo()
  const uiState = useUiState()
  const workspaceUiState = useWorkspaceUiState()
  const writeOnboarding = useOnboardingWrite()
  const tipsRoot = useRef<HTMLDivElement>(null)
  const config = useConfig()
  const workspaceConfig = useWorkspaceConfig()

  const [draft, setDraft] = useState<NewTaskDraft>(() => {
    const stored = readDraft(draftProjectId)
    return {
      ...stored,
      ...(requestedRunner ? { runner: requestedRunner, agentProfile: null, model: null, reasoningEffort: null } : {}),
      ...(deepLink.ref !== '' ? { text: deepLink.ref } : {}),
      ...(deepLink.skill !== ''
        ? { source: { source: 'skill', ref: deepLink.skill } as TaskSource }
        : {}),
    }
  })
  useEffect(() => {
    writeDraft(draft, draftProjectId)
  }, [draft, draftProjectId])
  const update = (patch: Partial<NewTaskDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))

  const [images, setImages] = useState(() => readAttachments(draftProjectId))
  useEffect(() => {
    writeAttachments(images, draftProjectId)
  }, [images, draftProjectId])

  const recentSources = uiState.data?.recentSources
  const skillsData = skills.data
  const skillUsage = uiState.data?.skillUsage
  const skillList = useMemo(
    () => orderSkillsByUsage(skillsData ?? [], skillUsage),
    [skillsData, skillUsage],
  )
  const workflowList = workflows.data?.workflows ?? []
  const projectList = projects.data?.projects ?? []
  /**
   * A URL project id → the id the draft and attachment stores are keyed by.
   *
   * The boot project mounts UNSCOPED (the step-3.1 invariant), so its key is `null` — the same
   * rule `ProjectScopeRoute` applies on the way in. Resolved from the same `bootProject` field
   * both sides read, so the hand-off below cannot write the departing composition under a key
   * the arriving mount will not look at.
   */
  const scopeKeyOf = (id: string): string | null =>
    projects.data?.bootProject === id ? null : id
  const catalogFailed =
    (skills.isError && skills.data === undefined) || (workflows.isError && workflows.data === undefined)
  const sourcesReady = !skills.isPending && !workflows.isPending && !uiState.isPending
  const inPlaceByDefault = config.data?.taskWorkspace === 'in-place'
  const askOffered = repo.data?.info != null && (inPlaceByDefault || config.data?.profile === 'trunk')
  const askWanted =
    askOffered &&
    draft.variants <= 1 &&
    draft.dispatch === null &&
    (draft.readOnly ?? (config.data?.profile === 'trunk' && looksLikeQuestion(draft.text)))
  const source =
    (catalogFailed ? draft.source : resolveSource(draft.source, skillList, workflowList)) ??
    projectDefaultSource(config.data, askWanted, catalogFailed ? null : skillList)
  const selectedSkill = source?.source === 'skill'
    ? skillList.find((skill) => skill.name === source.ref)
    : undefined

  const composerRef = useRef<ComposerHandle>(null)
  const templates = useMemo(
    () =>
      availablePromptTemplates(
        normalizePromptTemplates(uiState.data?.promptTemplates),
        health.data?.capabilities,
      ),
    [uiState.data?.promptTemplates, health.data?.capabilities],
  )
  const autoText = autoApplyText(templates, source?.source === 'skill' ? [source.ref] : [])
  const draftTextRef = useRef(draft.text)
  draftTextRef.current = draft.text
  const autoAppliedRef = useRef('')
  useEffect(() => {
    if (!sourcesReady) return
    const resolved = resolveAutoApply(draftTextRef.current, autoAppliedRef.current, autoText)
    autoAppliedRef.current = resolved.applied
    if (resolved.text !== draftTextRef.current) update({ text: resolved.text })
  }, [autoText, sourcesReady])

  const providers = useProviderStatus()
  const runners = usableRunners(providers.data)
  const piReady = runners.includes('pi')
  const providersReady = providers.isSuccess && piReady
  const piRow = piReady ? undefined : providerStatusFor(providers.data, 'pi')
  const startRefusal = () =>
    providers.isPending
      ? 'Checking that pi can start…'
      : providers.isError
        ? 'Could not check whether pi can start.'
        : piRow?.hint
          ? `pi cannot start: ${piRow.hint}`
          : 'pi is not ready to start on this host.'
  const runner = providersReady ? 'pi' : null
  const displayRunner = 'pi'
  const defaultRunner = config.data?.defaultRunner
  const catalog = useRunnerModels('pi')
  const modelsLocked = config.data?.modelsLocked === true
  const models = runner === null
    ? []
    : modelsForRunner(runner, catalog.data, [draft.model, config.data?.defaultModels?.[runner]])
  const model = runner === null
    ? ''
    : resolveModel(modelsLocked ? null : draft.model, runner, config.data?.defaultModels, catalog.data)
  const reasoningEffort = runner === null
    ? ''
    : resolveReasoningEffort(draft.reasoningEffort, runner, model, catalog.data)
  const reasoningEfforts = runner === null
    ? []
    : reasoningEffortsForModel(runner, model, catalog.data)

  const providersWereReady = useRef(false)
  useEffect(() => {
    const becameReady = providersReady && !providersWereReady.current
    providersWereReady.current = providersReady
    if (becameReady && document.activeElement === document.body) {
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe a task for the agent"]')
        ?.focus()
    }
  }, [providersReady])

  const hasGit = repo.data === undefined || repo.data.info !== null
  const variants = hasGit ? draft.variants : 1

  const worktreeToggleShown = hasGit

  const dispatchAvailable = health.data?.capabilities.dispatch === true && hasGit
  const dispatch: DispatchIntent | null = dispatchAvailable ? draft.dispatch : null
  const dispatchOn = dispatch !== null
  const [dispatchHintFlash, setDispatchHintFlash] = useState(false)
  const [dispatchSettingsOpen, setDispatchSettingsOpen] = useState(false)
  const dispatchHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const changeDispatch = (next: DispatchIntent | null) => {
    update({ dispatch: next })
    if (dispatchHintTimer.current !== null) clearTimeout(dispatchHintTimer.current)
    dispatchHintTimer.current = null
    setDispatchHintFlash(next !== null)
    if (next !== null) {
      dispatchHintTimer.current = setTimeout(() => setDispatchHintFlash(false), 6_000)
    }
  }
  useEffect(
    () => () => {
      if (dispatchHintTimer.current !== null) clearTimeout(dispatchHintTimer.current)
    },
    [],
  )

  const worktreeForced = variants > 1 || dispatchOn

  const runModeInput: ComposerRunModeInput = {
    hasGit,
    variants,
    explicitAutonomous: draft.autonomous,
    explicitWorktree: explicitWorktreeFor(draft, config.data?.taskWorkspace),
    interactive: selectedSkill?.interactive,
    configuredAutonomous: autoLandsUnreviewed(
      workspaceConfig.data?.composerDefaults?.autonomous
      ?? workspaceConfig.data?.composerDefaults?.inheritedAutonomous
      ?? 'source-dependent',
      config.data?.landing === 'auto',
    ),
    configuredWorktree: config.data?.taskWorkspace
      ? config.data.taskWorkspace === 'worktree'
      : workspaceConfig.data?.composerDefaults?.worktree
      ?? workspaceConfig.data?.composerDefaults?.inheritedWorktree
      ?? true,
    source: source?.source ?? 'workflow',
    dispatch: dispatchOn,
  }
  const runMode = resolveComposerRunMode(runModeInput)
  const defaultRunMode = resolveComposerRunMode({
    ...runModeInput,
    variants: 1,
    explicitAutonomous: null,
    explicitWorktree: null,
    dispatch: false,
  })
  const askOn = askWanted && !dispatchOn && variants <= 1
  const worktreeOn = runMode.worktree && !askOn
  const autonomousOn = runMode.autonomous

  const followupsToggleShown = health.data === undefined || health.data.capabilities.followups
  const generateFollowupsOn = followupsToggleShown
    ? (draft.generateFollowups ?? uiState.data?.lastGenerateFollowups ?? true)
    : false

  const [autoStarting, setAutoStarting] = useState(() => deepLink.auto && deepLink.ref !== '')
  const [notice, setNotice] = useState<DeepLinkNotice | null>(() =>
    !deepLink.auto && deepLink.ref !== '' ? { kind: 'prefill' } : null,
  )
  const deepLinkUrlCleaned = useRef(false)
  const deepLinkHandled = useRef(false)
  useEffect(() => {
    if (deepLinkUrlCleaned.current) return
    deepLinkUrlCleaned.current = true
    if (search.toString() !== '') void navigate('/new', { replace: true })
  }, [])
  useEffect(() => {
    if (deepLinkHandled.current) return
    if (!deepLink.auto || deepLink.ref === '') return
    if (providers.isPending) return
    if (scheduleRequest.current) {
      deepLinkHandled.current = true
      setAutoStarting(false)
      setNotice({ kind: 'prefill' })
      return
    }
    if (!providersReady || runner === null) {
      deepLinkHandled.current = true
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    if (config.isPending) return
    deepLinkHandled.current = true
    if (defaultRunner === undefined) {
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    if (runner !== defaultRunner) {
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    void (async () => {
      let launchKey = ''
      try {
        launchKey = (await getLaunchKey()).key
      } catch {
      }
      if (launchKey !== '' && deepLink.key === launchKey) {
        try {
          const created = await createRun(bookmarkletRunBody(deepLink, runner, defaultRunner))
          trackMessageSent('bookmarklet')
          clearStartedDraft(draftProjectId)
          void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
          void navigate(startedRunPath(created))
          return
        } catch (error) {
          setNotice({
            kind: 'failed',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      } else {
        setNotice({ kind: 'blocked' })
      }
      setAutoStarting(false)
    })()
  }, [config.isPending, defaultRunner, providers.isPending, providersReady, runner])
  useEffect(() => {
    if (notice === null || !sourcesReady) return
    setNotice(null)
    const unknownSkill =
      deepLink.skill !== '' && !catalogFailed && !skillList.some((s) => s.name === deepLink.skill)
        ? deepLink.skill
        : ''
    if (unknownSkill !== '') {
      update({ text: unknownSkillPrefillText(deepLink.skill, deepLink.ref), source: null })
    }
    const { message, tone } = deepLinkToast(notice, unknownSkill)
    toast(message, { tone })
    document
      .querySelector<HTMLButtonElement>(
        '[data-slot="composer"] button[aria-label="Start task"]',
      )
      ?.focus()
  }, [notice, sourcesReady])

  const [startChoice, setStartChoice] = useState<StartChoice | null>(null)
  const [scheduleBlocked, setScheduleBlocked] = useState<string>()
  const [scheduleLabel, setScheduleLabel] = useState<{ text: string; title: string }>()
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const recoveryKey = scheduleRecoveryKey(draftProjectId)
  const [scheduleRecovery, setScheduleRecovery] = useState(() => readScheduleRecovery(recoveryKey))
  const scheduleRequest = useRef<DeferredCreateInput | null>(scheduleRecovery)
  const [recovering, setRecovering] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string>()
  const finishSchedule = async (scheduled: Awaited<ReturnType<typeof createDeferredStart>>['scheduled'], preserveDraft: boolean) => {
    saveScheduleRecovery(recoveryKey, null)
    markScheduledTasks()
    if (!preserveDraft) clearStartedDraft(draftProjectId)
    scheduleRequest.current = null
    setScheduleRecovery(null)
    await queryClient.invalidateQueries({ queryKey: automationsQueryKey() })
    if (scheduled.outcome === 'cancelled') toast('The original schedule was already cancelled.')
    navigate(scheduled.outcome === 'launched' && scheduled.runIds[0] ? `/tasks/${scheduled.runIds[0]}` : '/')
  }
  const sendSchedule = async (request: DeferredCreateInput, preserveDraft = false) => {
    const wasAmbiguous = scheduleRequest.current !== null
    scheduleRequest.current = request
    saveScheduleRecovery(recoveryKey, request)
    let result: Awaited<ReturnType<typeof createDeferredStart>>
    try {
      result = await createDeferredStart(request)
    } catch (error) {
      const rejected = !wasAmbiguous && error instanceof ApiError && (error.status === 400 ||
        (error.status === 409 && (error.message === 'Settings or reset time changed. Check the preview again.' ||
          error.message === 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0')))
      if (rejected) {
        saveScheduleRecovery(recoveryKey, null)
        scheduleRequest.current = null
        setScheduleRecovery(null)
        setStartChoice(choice => choice ? { start: choice.start, invalidated: error.message } : choice)
      } else {
        setScheduleRecovery(request)
      }
      throw error
    }
    await finishSchedule(result.scheduled, preserveDraft)
  }
  const recoverSchedule = async () => {
    if (!scheduleRequest.current || recovering) return
    setRecovering(true)
    setRecoveryError(undefined)
    try {
      await sendSchedule(scheduleRequest.current, true)
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : String(error))
    } finally {
      setRecovering(false)
    }
  }
  const taskBody = (text: string, submitted: AttachmentEntry[]) => {
    return buildCreateRunBody({
        task: text.trim(),
        source,
        model,
        reasoningEffort,
        modelsLocked,
        runner: 'pi',
        runnerExplicit: true,
        variants,
        images: submitted,
        worktree: worktreeOn,
        newBranch: draft.newBranch,
        branch: draft.branchName,
        autonomous: autonomousOn,
        generateFollowups: generateFollowupsOn,
        todoId: deepLink.todo,
        dispatch,
        readOnly: askOn,
        inPlaceByDefault,
      })
  }
  const schedulingDisabledReason = images.length ? 'Remove attachments to schedule this task.' : deepLink.todo ? 'Tasks linked to a todo can only start now.' : health.data?.capabilities?.automations !== true ? 'Scheduling is disabled on this server.' : undefined
  const previewTask = taskBody(draft.text, images)
  const scheduleReady = !schedulingDisabledReason && !!startChoice?.preview && Date.parse(startChoice.preview.notBefore) > Date.now() && startChoice.settingsKey === previewSettingsKey(previewTask)
  const schedule = useStartTimePicker({
    task: previewTask,
    value: startChoice,
    onChange: setStartChoice,
    disabledReason: schedulingDisabledReason,
    onBlockedChange: setScheduleBlocked,
    onLabelChange: setScheduleLabel,
    open: scheduleOpen,
    onOpenChange: setScheduleOpen,
  })
  const [optionsOpen, setOptionsOpen] = useState(false)
  const openSchedule = () => {
    setOptionsOpen(true)
    setScheduleOpen(true)
  }
  const submit = async (text: string, submitted: AttachmentEntry[]) => {
    if (scheduleRequest.current) throw new Error('Recover the original schedule before starting another task.')
    if (!providersReady || runner === null) {
      throw new Error(startRefusal())
    }
    if (!sourcesReady) {
      throw new Error('Still loading workflows and skills — try again in a second.')
    }
    const body = taskBody(text, submitted)
    if (startChoice) {
      if (schedulingDisabledReason || !startChoice.preview || Date.parse(startChoice.preview.notBefore) <= Date.now() || startChoice.settingsKey !== previewSettingsKey(body)) throw new Error('Check the start time again after changing the task settings.')
      await sendSchedule({ task: body, start: startChoice.start, previewRevision: startChoice.preview.previewRevision, idempotencyKey: crypto.randomUUID() })
      trackTaskScheduled(startChoice.start.kind === 'at' ? 'at' : 'usage_reset')
      return
    }
    const created = await createRun(body)
    trackMessageSent('new_task')
    void putUiState({
      lastTask: source,
      ...(source ? { recentSources: pushRecentSource(recentSources, source) } : {}),
      ...(followupsToggleShown ? { lastGenerateFollowups: generateFollowupsOn } : {}),
      ...(source?.source === 'skill' && uiState.data !== undefined
        ? { skillUsage: bumpSkillUsage(uiState.data.skillUsage, source.ref) }
        : {}),
    })
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.uiState }))
      .catch(() => {})
    clearStartedDraft(draftProjectId)
    void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    navigate(startedRunPath(created))
  }

  const projectName =
    projectList.find((project) => project.id === (urlProjectId ?? projects.data?.bootProject))?.name
    ?? basename(health.data?.repoRoot ?? repo.data?.info?.root)
    ?? urlProjectId
    ?? 'this project'
  const baseBranch = repo.data?.info ? repo.data.baseBranch ?? repo.data.info.branch : undefined
  const modelLabel = models.find((m) => m.id === model)?.label ?? 'auto'
  /** ONE `agent · model` chip: the runner pill and the model pill joined at the hip. */
  const enginePill = (
    <span data-slot="engine-pill" className="inline-flex min-w-0 max-w-full items-center">
      <PickerPill
        slot="model-pill"
        ariaLabel="Model"
        label={modelLabel}
        value={model}
        disabled={!providersReady}
        readOnly={modelsLocked}
        className={modelPillClass}
        hint={modelLabel}
        disabledHint={
          modelsLocked
            ? 'Model selection is locked to native coding-agent settings.'
            : undefined
        }
        onPick={(next) => update({ model: next, reasoningEffort: null })}
        options={models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }))}
        searchPlaceholder="Search models…"
        status={modelCatalogStatus(displayRunner, catalog.data, catalog.isError)}
      />
    </span>
  )
  const sourcePill = (
    <SourcePill
      source={source}
      ready={sourcesReady}
      skills={skillList}
      skillUsage={skillUsage}
      workflows={workflowList}
      onPick={(next) => update({ source: next })}
    />
  )
  const effortOffered = runner !== null && reasoningEffortOffered(displayRunner, model, reasoningEfforts)
  const isolationShown = worktreeToggleShown && (!askOn || dispatchAvailable)
  const optionsSummary = composerOptionsSummary({
    variants,
    autonomous: autonomousOn,
    defaultAutonomous: defaultRunMode.autonomous,
    worktree: worktreeOn,
    defaultWorktree: defaultRunMode.worktree,
    isolationChoosable: hasGit && !askOn && !worktreeForced,
    dispatch: dispatchOn,
    effort: effortOffered && draft.reasoningEffort ? reasoningEffort : null,
  })
  const optionRows: ComposerOptionRow[] = [
    { id: 'source', label: 'Skill · workflow', control: sourcePill },
    {
      id: 'variants',
      label: 'Variants',
      control: (
        <PickerPill
          slot="variants-pill"
          ariaLabel="Parallel variants"
          label={variants > 1 ? `×${variants} variants` : '×1'}
          value={String(variants)}
          onPick={(next) => update({ variants: Number(next) })}
          disabled={!hasGit}
          hint="How many times to run this task in parallel — each variant gets its own worktree, and you pick the diff you keep. ×1 runs it once."
          disabledHint="Parallel variants need a git repository — each variant runs in its own worktree."
          options={[
            { value: '1', label: '×1', desc: 'One run' },
            { value: '2', label: '×2 variants', desc: 'Two competing runs — pick the diff you keep' },
            { value: '3', label: '×3 variants', desc: 'Three competing runs — pick the diff you keep' },
          ]}
        />
      ),
    },
    { id: 'engine', label: 'Agent · model', control: enginePill },
    ...(effortOffered
      ? [{
          id: 'effort',
          label: 'Effort',
          control: (
            <ReasoningEffortPill
              runner={displayRunner}
              model={model}
              value={reasoningEffort}
              options={reasoningEfforts}
              disabled={!providersReady}
              modelsLocked={modelsLocked}
              onPick={(next) => update({ reasoningEffort: next || null })}
              bare
            />
          ),
        }]
      : []),
    ...(isolationShown
      ? [{
          id: 'isolation',
          label: 'Isolation',
          wide: true,
          control: (
            <>
              {askOn ? null : (
                <PickerPill
                  slot="isolation-pill"
                  ariaLabel="Isolation"
                  label={worktreeOn ? 'worktree' : 'in place'}
                  value={worktreeOn ? 'worktree' : 'in-place'}
                  disabled={worktreeForced}
                  hint="Where the agent works: an isolated worktree on its own branch, or the repo working tree"
                  disabledHint={
                    dispatchOn
                      ? "Dispatch forks this task's commits — subtasks need a worktree"
                      : 'Parallel variants always use isolated worktrees'
                  }
                  onPick={(next) =>
                    update({ worktree: next === 'worktree', worktreeBasis: config.data?.taskWorkspace ?? 'default' })
                  }
                  options={[
                    { value: 'worktree', label: 'worktree', desc: 'An isolated worktree on its own branch — review everything before it lands' },
                    { value: 'in-place', label: 'in place', desc: 'The repo working tree — your checkout is modified directly' },
                  ]}
                />
              )}
              {!worktreeOn && !askOn ? (
                <NewBranchToggle
                  on={draft.newBranch === true}
                  name={draft.branchName ?? ''}
                  onChange={(on) => update({ newBranch: on })}
                  onNameChange={(branchName) => update({ branchName })}
                />
              ) : null}
              <DispatchToggle
                available={dispatchAvailable}
                value={dispatch}
                onChange={changeDispatch}
                onSettingsOpenChange={setDispatchSettingsOpen}
                runners={runners}
                parentRunner={displayRunner}
                parentModels={models}
              />
            </>
          ),
        }]
      : []),
    {
      id: 'mode',
      label: 'Mode',
      control: (
        <>
          <PickerPill
            slot="mode-pill"
            ariaLabel="Mode"
            label={autonomousOn ? 'autonomous' : 'supervised'}
            value={autonomousOn ? 'autonomous' : 'supervised'}
            hint="Whether the agent pauses for you or runs to completion on its own"
            onPick={(next) => update({ autonomous: next === 'autonomous' })}
            options={[
              { value: 'supervised', label: 'supervised', desc: 'Pauses when the agent needs you — nothing lands without your review' },
              { value: 'autonomous', label: 'autonomous', desc: 'Runs to completion without pausing for you' },
            ]}
          />
          {askOffered ? (
            <AskToggle on={askOn} auto={draft.readOnly === undefined} onChange={(on) => update({ readOnly: on })} />
          ) : null}
        </>
      ),
    },
    ...(followupsToggleShown
      ? [{
          id: 'followups',
          label: 'Follow-ups',
          control: (
            <GenerateFollowupsToggle
              on={generateFollowupsOn}
              onChange={(on) => update({ generateFollowups: on })}
            />
          ),
        }]
      : []),
    ...(repo.data?.info
      ? [{ id: 'base', label: 'Base branch', control: <BaseBranchPill repo={repo.data} /> }]
      : []),
    { id: 'start', label: 'Start', control: <StartTimePopover state={schedule} trigger="chip" /> },
  ]

  if (autoStarting) {
    return (
      <div
        data-route="new"
        className="relative isolate flex min-h-full flex-col items-center justify-center overflow-x-clip px-6"
      >
        <TwinkleBackdrop />
        <div data-slot="auto-starting" role="status" className="text-center">
          <h1 className="animate-pulse text-lg font-semibold tracking-tight">Starting task…</h1>
          <p className="mt-1.5 text-ui text-muted-foreground">
            Launched from a bookmarklet — taking you to the run.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div
      data-route="new"
      data-onboarding=""
      className="relative isolate flex min-h-full flex-col items-center overflow-x-clip px-6 pt-[clamp(32px,7vh,84px)] pb-16 max-md:px-3.5 max-md:pt-7"
    >
      {}
      <div ref={tipsRoot} className="relative w-full max-w-[720px]">
        <header className="mb-7 text-center max-md:mb-5">
          <h1 className="text-4xl font-light tracking-tight text-balance text-foreground max-md:text-3xl">
            What should the agent work on?
          </h1>
          {}
          <p data-slot="run-mode-note" className="mx-auto mt-3 max-w-md text-lead text-muted-foreground max-md:text-ui">
            {composerRunModeNote({
              worktree: worktreeOn,
              hasGit,
              dispatch: dispatchOn,
              autonomous: autonomousOn,
              newBranch: draft.newBranch,
              readOnly: askOn,
              variants,
              autoLand: config.data?.landing === 'auto' && config.data.landingBlocked === null,
            })}
          </p>
          <p data-slot="vito-unwired-note" className="mx-auto mt-2 max-w-md text-ui text-muted-foreground/80 max-md:text-sm">
            This cockpit is Vito's: the task text, the model and the attachments reach the run. The skill and
            workflow picker, variants, scheduling and the toggles below only render — they are not wired yet.
          </p>
        </header>

        {scheduleRecovery && (
          <div role="alert" className="mb-4 rounded-lg border p-4 text-sm">
            <p>The original task may already be scheduled. Recover it before starting another task.</p>
            <p className="mt-2 whitespace-pre-wrap">{scheduleRecovery.task.task}</p>
            <p className="mt-2">Recovery uses the original prompt, settings and start time. Your current edits will not be submitted. If scheduling is disabled, restore it on the server and retry recovery; the original request is kept to prevent duplicates. Once recovered, you can manage the task in Scheduled.</p>
            <button type="button" className="mt-3 underline" disabled={recovering} onClick={() => void recoverSchedule()}>
              {recovering ? 'Recovering original schedule…' : 'Recover original schedule'}
            </button>
          </div>
        )}
        {recoveryError && <p role="alert" className="mb-3 text-sm">{recoveryError}</p>}
        <Composer
          ref={composerRef}
          onSubmit={submit}
          value={draft.text}
          onValueChange={(text) => update({ text })}
          images={images}
          onImagesChange={setImages}
          autoFocus
          placeholder="Describe a task for the agent — / for skills…"
          ariaLabel="Describe a task for the agent"
          sendAriaLabel={startChoice ? 'Schedule task' : 'Start task'}
          sendLabel={startChoice ? 'Schedule task' : 'Start'}
          submitDisabled={!!scheduleRecovery || recovering || !sourcesReady || (!!startChoice && !scheduleReady)}
          disabled={!providersReady}
          disabledReason={startRefusal()}
          autocompleteSkills
          sendShortcut="↵"
          options={{
            eyebrow: `Options · remembered for ${projectName}`,
            rows: optionRows,
            open: optionsOpen,
            onOpenChange: (open) => {
              setOptionsOpen(open)
              if (!open) setScheduleOpen(false)
            },
            onOpenAutoFocus: (event) => {
              if (scheduleOpen) event.preventDefault()
            },
            onReset: () => {
              resetDraftOptions(draftProjectId)
              setDraft(readDraft(draftProjectId))
              setStartChoice(null)
            },
            summary: optionsSummary,
          }}
          footerStart={
            <>
              {}
              <PromptTemplateMenu
                templates={templates}
                iconOnly
                onInsert={(text) => composerRef.current?.insertAtCaret(text)}
              />
              {}
              {projectList.length > 1 && urlProjectId !== undefined ? (
                <ProjectPill
                  projects={projectList}
                  projectId={urlProjectId}
                  base={baseBranch}
                  onPick={(next) => {
                    const result = handOffComposition(draftProjectId, scopeKeyOf(next))
                    if (!result.moved && result.reason === 'destination-busy') {
                      const departingName =
                        projectList.find(
                          (project) => project.id === (draftProjectId ?? projects.data?.bootProject),
                        )?.name ?? urlProjectId
                      const destinationName = projectList.find((project) => project.id === next)?.name ?? next
                      toast(
                        `Kept your draft in ${departingName}; ${destinationName} already has an unsent draft.`,
                        { tone: 'danger' },
                      )
                    }
                    navigate(`/p/${encodeURIComponent(next)}/new`, { replace: true })
                  }}
                />
              ) : (
                <span
                  data-slot="project-chip"
                  title="Which project this task runs in — and the branch its worktree forks from"
                  className={cn(chipClass, 'cursor-default hover:bg-card hover:text-muted-foreground')}
                >
                  <FolderOpenIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
                  <span className="max-w-48 truncate">
                    {projectName}
                    {baseBranch ? ` · from ${baseBranch}` : ''}
                  </span>
                </span>
              )}
              {sourcePill}
              {enginePill}
            </>
          }
          footerEnd={
            <>
              {startChoice && scheduleLabel && !scheduleBlocked ? (
                <button type="button" data-slot="schedule-summary" title={scheduleLabel.title}
                  onClick={openSchedule}
                  className="flex max-w-[16rem] items-center gap-1 truncate rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                  <Clock3Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{scheduleLabel.text}</span>
                </button>
              ) : null}
              {startChoice && scheduleBlocked ? (
                <span role="status" data-slot="schedule-blocked" title={scheduleBlocked}
                  className="max-w-[16rem] truncate text-xs text-muted-foreground">
                  {scheduleBlocked}
                </span>
              ) : null}
              {!providersReady && !providers.isPending ? (
                <Link
                  to="/settings/agents#providers"
                  className="text-xs font-medium text-foreground underline underline-offset-4"
                >
                  Configure providers
                </Link>
              ) : null}
            </>
          }
        />

        {}
        {selectedSkill?.interactive && (draft.autonomous === null || draft.worktree === null) ? (
          <p data-slot="interactive-skill-hint" className="mt-2 px-1 text-label text-muted-foreground">
            This skill recommends an interactive run in the current checkout. You can change either setting in Options.
          </p>
        ) : null}

        {dispatchOn && (dispatchSettingsOpen || dispatchHintFlash) ? (
          <p
            data-slot="dispatch-hint"
            className="mt-2 rounded-md border border-primary/25 bg-primary/[0.07] px-3 py-1.5 text-xs text-muted-foreground"
          >
            <strong className="font-semibold text-foreground">Dispatch is on.</strong> Splits this
            task into subtasks it runs as separate tasks. Worktree stays on. Long-press the icon
            for limits.
          </p>
        ) : null}

        <ComposerTips
          anchorRoot={tipsRoot}
          ready={providersReady && sourcesReady && !scheduleRecovery}
          loaded={workspaceUiState.data !== undefined}
          seen={workspaceUiState.data?.onboarding?.composerTipsSeen}
          off={workspaceUiState.data?.onboarding?.composerTipsOff}
          onSeen={(id) => writeOnboarding((current) => ({ composerTipsSeen: markTipSeen(current?.composerTipsSeen, id) }))}
          onOff={(off) => writeOnboarding({ composerTipsOff: off })}
        />

        <SuggestedChips onPick={(text) => update({ text })} />
      </div>
    </div>
  )
}

/** The Ask chip (spec 2026-10-20-trunk-based-projects): a read-only question about the
 *  checkout — no branch, no lease, nothing lands. */
function AskToggle({ on, auto, onChange }: { on: boolean; auto: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      data-slot="ask-toggle"
      onClick={() => onChange(!on)}
      title={
        on
          ? `Read-only question — answers from the checkout, changes nothing${auto ? ' (picked because the message is a question)' : ''}`
          : 'Check to ask a read-only question instead of filing a change'
      }
      className={cn(chipClass, on && 'border-primary/60 text-foreground')}
    >
      {on ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
      ) : (
        <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
      )}
      Ask
    </button>
  )
}

/** In-place on a new branch (spec 2026-10-19-repo-git-sync): shown only with the worktree off.
 *  Checked forks the checkout onto `name` (or a generated branch) from the base first. */
function NewBranchToggle({
  on,
  name,
  onChange,
  onNameChange,
}: {
  on: boolean
  name: string
  onChange: (on: boolean) => void
  onNameChange: (name: string) => void
}) {
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        data-slot="new-branch-toggle"
        onClick={() => onChange(!on)}
        title={
          on
            ? 'Switches the repo checkout to a new branch from the base before the agent starts'
            : 'Runs on whatever branch is checked out — check to start a new branch from the base'
        }
        className={cn(chipClass, on && 'border-primary/60 text-foreground')}
      >
        {on ? (
          <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
        ) : (
          <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
        )}
        New branch
      </button>
      {on ? (
        <input
          aria-label="New branch name"
          data-slot="new-branch-name"
          value={name}
          placeholder="feat/… (auto)"
          onChange={(event) => onNameChange(event.target.value)}
          className="h-6 w-36 rounded-md border border-input bg-card px-2 font-mono text-meta outline-none focus-visible:border-ring"
        />
      ) : null}
    </span>
  )
}

/** Follow-up toggle: checked lets agents append newly discovered work to the task inbox.
 *  Handoff journaling remains active either way. */
function GenerateFollowupsToggle({
  on,
  onChange,
}: {
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      data-slot="generate-followups-toggle"
      onClick={() => onChange(!on)}
      title={
        on
          ? 'Agents can add newly discovered follow-up work to the task inbox'
          : 'Follow-up generation is off; agents still maintain the handoff journal'
      }
      className={cn(chipClass, on && 'border-primary/60 text-foreground')}
    >
      {on ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
      ) : (
        <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
      )}
      Follow-ups
    </button>
  )
}

/**
 * Rank the registry against the pill's search box.
 *
 * Ranked in JS with cmdk's own filtering off (#484 — cmdk's score-sort does not re-order these
 * pickers reliably). Registry order is `lastOpenedAt`, so an empty search shows the same
 * recency the sidebar does; a typed query floats name/id PREFIX matches above mid-string ones,
 * each group still in recency order.
 */
function matchProjects(
  projects: readonly ProjectListEntry[],
  search: string,
): ProjectListEntry[] {
  const query = search.trim().toLowerCase()
  if (query === '') return [...projects]
  const rank = (project: ProjectListEntry): number => {
    const name = project.name.toLowerCase()
    const id = project.id.toLowerCase()
    if (name.startsWith(query) || id.startsWith(query)) return 0
    if (name.includes(query) || id.includes(query)) return 1
    return 2
  }
  return projects
    .map((project, index) => ({ project, rank: rank(project), index }))
    .filter((entry) => entry.rank < 2)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.project)
}

/**
 * The project pill (multi-project spec §"New task"; mockup new-task-project.html) — the
 * composer's scope selector, preselected from the URL.
 *
 * Picking a project NAVIGATES to that project's composer rather than swapping local state:
 * `/p/<id>/new` is the single place the scope is decided (the step-3.2 route gate), and every
 * part of this screen that must re-resolve already keys off it — the skill/workflow picker and
 * `/`-autocomplete (`/api/p/<id>/skills`), the runner and model probes, the base-branch pill,
 * the per-project draft, and the `POST /api/p/<id>/runs` submit target. Doing it any other way
 * would mean a second, parallel notion of "the active project" living in this component.
 *
 * `replace`: a scope swap corrects where you are, it is not a place to go Back to — Back stays
 * whatever brought you to the composer.
 */
function ProjectPill({
  projects,
  projectId,
  base,
  onPick,
}: {
  projects: readonly ProjectListEntry[]
  projectId: string
  /** The branch a worktree forks from — `cezar · from main`, the pill answering "where". */
  base?: string
  onPick: (projectId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const selected = projects.find((project) => project.id === projectId)
  const matched = matchProjects(projects, search)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setSearch('')
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="project-pill"
          aria-label="Project"
          title="Which project this task runs in — its skills, workflows, settings and draft"
          className={cn(chipClass, 'border-foreground/60 text-foreground')}
        >
          <FolderOpenIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
          {}
          <span className="max-w-48 truncate">
            {selected?.name ?? projectId}
            {base ? ` · from ${base}` : ''}
          </span>
          {chevron}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-[300px] max-w-[calc(100vw-2rem)] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput placeholder="search projects…" value={search} onValueChange={setSearch} />
          {}
          <CommandList
            data-slot="project-menu"
            className="max-h-[min(18rem,calc(var(--radix-popover-content-available-height)-3rem))]"
          >
            {matched.length === 0 ? <CommandEmpty>Nothing matches.</CommandEmpty> : null}
            {matched.map((project) => (
              <CommandItem
                key={project.id}
                value={project.id}
                keywords={[project.name]}
                data-slot="project-option"
                data-project-id={project.id}
                disabled={project.status === 'missing'}
                onSelect={() => {
                  onPick(project.id)
                  setOpen(false)
                }}
              >
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{project.name}</span>
                {project.status === 'missing' ? (
                  <span className="shrink-0 text-meta text-soft-foreground">folder not found</span>
                ) : project.branch !== undefined ? (
                  <span className="shrink-0 font-mono text-meta text-soft-foreground">
                    {project.branch}
                  </span>
                ) : null}
                {project.id === projectId ? (
                  <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                ) : null}
              </CommandItem>
            ))}
          </CommandList>
          {}
          <p className="border-t border-border px-3 py-2 text-meta leading-snug text-soft-foreground">
            Skills, workflows, settings and the draft re-resolve against the selected project.
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Base-branch picker: worktrees fork from it and PRs target it. It is repo-level CONFIG
 *  (`PUT /api/config`, exactly the legacy Repo tab's picker), not a per-run flag — so it
 *  mutates the server and refetches, rather than living in the draft. Hidden without git. */
function BaseBranchPill({ repo }: { repo: RepoResponse }) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (baseBranch: string | null) => putConfig({ baseBranch }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.repo })
      toast(
        result.baseBranch
          ? `New tasks will branch off "${result.baseBranch}" (PRs target it too).`
          : 'Base branch cleared — new tasks fork from the checked-out branch.',
      )
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  if (!repo.info) return null
  const current = repo.baseBranch ?? repo.info.branch
  return (
    <PickerPill
      slot="base-pill"
      ariaLabel="Base branch"
      label={<span className="font-mono text-meta">{current}</span>}
      value={repo.baseBranch ?? ''}
      onPick={(value) => mutation.mutate(value === '' ? null : value)}
      searchPlaceholder="Search branches…"
      options={[
        { value: '', label: `follow checked-out branch (${repo.info.branch})`, desc: 'New task worktrees fork from whatever branch is checked out' },
        ...repo.branches.map((branch) => ({ value: branch, label: branch })),
      ]}
    />
  )
}

/** Honest static starters, the welcome page's three: they only fill the textarea — the user
 *  still aims and submits. */
const SUGGESTIONS = [
  { icon: FlaskConicalIcon, label: 'Fix a failing test', task: 'Fix a failing or flaky test' },
  { icon: GitCommitHorizontalIcon, label: 'Summarize recent commits', task: 'Summarize recent commits on this branch' },
  { icon: FileTextIcon, label: 'Update the README', task: 'Update the README for recent changes' },
]

function SuggestedChips({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="mt-4 flex flex-wrap justify-center gap-2 max-md:justify-start">
      {SUGGESTIONS.map(({ icon: Icon, label, task }) => (
        <button key={label} type="button" data-slot="suggested-chip" onClick={() => onPick(task)} className={ghostChip}>
          <Icon aria-hidden="true" className="size-3.5" />
          {label}
        </button>
      ))}
    </div>
  )
}
