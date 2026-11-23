import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { ApiError, adoptRunPr, createRunPr, landRun, pushRun } from '@/api/client'
import { queryKeys, useConfig, useRepo, useRunGitStatus } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { useReferenceStatus } from '@/components/reference-status'
import { toast } from '@/components/ui/toaster'
import { useActiveForge } from '@/lib/active-forge'
import {
  gitActionPolicy,
  trunkBranchGitActionPolicy,
  trunkGitActionPolicy,
  type GitAction,
  type GitActionId,
  type GitActionState,
} from '@/lib/git-actions'
import { ownedTaskPr } from '@/lib/tasks-table'

import { useAskAnswer } from '../task-thread/ask-answer'
import {
  commitPrompt,
  createPrPrompt,
  fixChecksPrompt,
  inPlacePrPrompt,
  inPlaceUpdatePrompt,
  isRunActive,
  landBranchPrompt,
  pushPrompt,
  resolveConflictsPrompt,
  updateBranchPrompt,
} from '../task-thread/run-actions'
import { CommitDialog } from './commit-dialog'

/** The run's next git step: the policy's one action (or none), what pressing it does, and the
 *  dialog it may open. */
export interface RunGitStep {
  action: GitAction | null
  /** The step whose request (or, for an agent step, the turn it started) is still in flight. */
  pending: GitActionId | null
  /** The task's agent can take a git step right now; false means the server stands in for it. */
  byAgent: boolean
  onAction: (id: GitActionId) => void
  dialogs: ReactNode
  /** The commit dialog is up — the palette keeps its subject while it is. */
  commitOpen: boolean
}

/** How long a sent agent step waits to see its turn start before it stops spinning. */
const HANDOFF_GRACE_MS = 30_000
/** After the turn a step was queued behind ends: its own turn starts at once, or it was folded into
 *  the one that just ended. */
const QUEUED_TURN_GRACE_MS = 3_000

const isCreatePr = (id: GitActionId) => id === 'create-pr' || id === 'create-draft-pr'

/**
 * One in-flight git step per task, shared by every surface that offers it — the run header, the
 * review panel and the ⌘P palette each call `useRunGitStep`, and a step sent from one must block
 * the others (a second send repeats the agent's work) and be adopted once, not per surface.
 * `sending` covers the request; `handedOff` the agent's turn, until it is seen to start and end.
 */
interface Flight {
  id: GitActionId
  phase: 'sending' | 'handedOff'
  sawTurn: boolean
  sentAt: number
  /** Sent while a turn was already running: that turn is not this step's — wait it out first. */
  afterCurrentTurn: boolean
  /** How long to wait for the step's own turn to show before letting go. */
  graceMs: number
}
const flights = new Map<string, Flight>()
const flightListeners = new Set<() => void>()
const subscribeFlights = (listener: () => void) => {
  flightListeners.add(listener)
  return () => flightListeners.delete(listener)
}
function setFlight(runId: string, flight: Flight | null): void {
  if (flight) flights.set(runId, flight)
  else flights.delete(runId)
  for (const listener of flightListeners) listener()
}
/** Ends `flight` if it is still the current one — true for exactly one caller, so the work that
 *  follows (adoption) runs once however many surfaces saw the turn end. */
function endFlight(runId: string, flight: Flight): boolean {
  if (flights.get(runId) !== flight) return false
  setFlight(runId, null)
  return true
}
/** Tests only: no flight survives into the next case. */
export function __resetGitStepFlights(): void {
  flights.clear()
}

/**
 * The run's one git step, self-contained: it reads the worktree's cheap `git status` answer,
 * asks `gitActionPolicy` for the next step, and owns the mutations and the commit dialog behind
 * it. A hook rather than a button so the run header can paint the SAME step twice — the desktop
 * button and the phone menu's first item — from one state, one mutation and one commit dialog.
 * Must be called under a `ReferenceStatusProvider` that asks about the task's PRs (the run header
 * is one), so the merged/closed/conflict/CI answers are known.
 */
export function useRunGitStep(run: ApiRun): RunGitStep {
  const owned = ownedTaskPr(run)
  const prUrl = owned?.url ?? (owned?.number !== undefined ? `#${owned.number}` : undefined)
  const prNumber = owned?.number
  const prEntry = useReferenceStatus('PR', prNumber)
  const prStatus = prEntry.status
  const finished = prStatus === 'merged' || prStatus === 'closed'
  const forge = useActiveForge()
  const repo = useRepo()
  const config = useConfig()
  const autoLandProject = config.data?.landing === 'auto' && config.data.landingBlocked === null
  const trunk = !run.worktreePath && run.worktree === false && !run.readOnly && autoLandProject
  const trunkBase = config.data?.baseBranch ?? repo.data?.info?.branch ?? 'main'
  const status = useRunGitStatus(run.id, (Boolean(run.worktreePath) || trunk) && !finished, isRunActive(run.status) || trunk)
  const trunkBranchCandidate = Boolean(run.worktreePath) && !run.readOnly && !run.dispatch?.parentRunId && autoLandProject
  const baseRemote = status.data?.baseTracked === true ? status.data.baseRemote : undefined
  const trunkBranch = trunkBranchCandidate && baseRemote !== undefined && basedOn(run.baseBranch, trunkBase, baseRemote)
  const trunkBranchLoading = trunkBranchCandidate && status.isLoading
  const queryClientForStatus = useQueryClient()
  useEffect(() => {
    void queryClientForStatus.invalidateQueries({ queryKey: queryKeys.runs.gitStatus(run.id) })
  }, [run.status, run.id, queryClientForStatus])
  const [commitOpen, setCommitOpen] = useState(false)
  const [commitAndPush, setCommitAndPush] = useState(false)
  const agent = useAskAnswer(run, undefined, 'git_step')
  const agentBlockedBy = agent.blockedBy ?? (agent.providerPending ? 'provider' : undefined)
  const agentReason = agent.reason ?? (agent.providerPending ? 'Checking agent providers…' : undefined)
  const queryClient = useQueryClient()
  const invalidateRuns = () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
  const flight = useSyncExternalStore(subscribeFlights, () => flights.get(run.id) ?? null)
  const turnRunning = run.status === 'running' || run.status === 'queued'
  const prUrlRef = useRef(prUrl)
  prUrlRef.current = prUrl
  const adoptIfCreatePr = (ended: Flight) => {
    if (isCreatePr(ended.id) && !prUrlRef.current) void adoptPr()
  }
  useEffect(() => {
    if (!flight || flight.phase !== 'handedOff') return
    if (flight.afterCurrentTurn) {
      if (!turnRunning) {
        setFlight(run.id, { ...flight, afterCurrentTurn: false, sentAt: Date.now(), graceMs: QUEUED_TURN_GRACE_MS })
      }
      return
    }
    if (turnRunning) {
      if (!flight.sawTurn) setFlight(run.id, { ...flight, sawTurn: true })
      return
    }
    if (flight.sawTurn) {
      if (endFlight(run.id, flight)) adoptIfCreatePr(flight)
      return
    }
    const expire = () => {
      if (endFlight(run.id, flight)) adoptIfCreatePr(flight)
    }
    const left = flight.graceMs - (Date.now() - flight.sentAt)
    if (left <= 0) {
      expire()
      return
    }
    const timer = setTimeout(expire, left)
    return () => clearTimeout(timer)
  }, [turnRunning, flight])
  const adoptPr = async () => {
    try {
      const adopted = await adoptRunPr(run.id)
      if (adopted.found) void invalidateRuns()
    } catch {
    }
  }
  /** Send one git step to the agent, by its name (`Create PR`, …). */
  const promptAgent = async (id: GitActionId, buildPrompt: () => string) => {
    if (flights.has(run.id) || agentBlockedBy) return
    if (agent.isPending) {
      toast('Another message to the task is still being delivered — try again in a moment')
      return
    }
    const sending: Flight = {
      id,
      phase: 'sending',
      sawTurn: false,
      sentAt: Date.now(),
      afterCurrentTurn: turnRunning,
      graceMs: HANDOFF_GRACE_MS,
    }
    setFlight(run.id, sending)
    const failure = await agent.send(buildPrompt())
    if (flights.get(run.id) !== sending) return
    if (failure) {
      setFlight(run.id, null)
      toast(failure, { tone: 'danger' })
    } else {
      setFlight(run.id, { ...sending, phase: 'handedOff', sentAt: Date.now() })
    }
  }

  const onError = (error: Error) => toast(error.message, { tone: 'danger' })

  const push = useMutation({
    mutationFn: () => pushRun(run.id),
    onSuccess: (result) => {
      toast(
        result.upstreamSet
          ? `Pushed ${result.branch} to ${result.remote} (upstream set)`
          : `Pushed ${result.branch} to ${result.remote}`,
      )
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.gitStatus(run.id) })
    },
    onError,
  })
  const land = useMutation({
    mutationFn: () => landRun(run.id),
    onSuccess: (answer) => {
      const text = answer.message.charAt(0).toUpperCase() + answer.message.slice(1)
      toast(text, answer.outcome === 'busy' || answer.outcome === 'unavailable' ? { tone: 'danger' } : undefined)
      void invalidateRuns()
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.gitStatus(run.id) })
    },
    onError,
  })
  const createPr = useMutation({
    mutationFn: (draft: boolean) => createRunPr(run.id, { draft }),
    onSuccess: (result, draft) => {
      toast(result.updated ? `PR updated — ${result.url}` : `${draft ? 'Draft PR' : 'PR'} created — ${result.url}`)
      void invalidateRuns()
    },
    onError,
  })

  const refused = status.isError && status.error instanceof ApiError && status.error.status === 409
  const agentBlocked = agentBlockedBy ? (agentReason ?? 'the agent cannot be reached') : undefined
  const trunkAction = trunk
    ? trunkGitActionPolicy({
        status: run.status,
        base: trunkBase,
        uncommitted: status.data?.uncommitted,
        unpushed: status.data?.unpushed,
        behind: status.data?.behind,
        forge: forge ?? null,
        agentBlocked,
        assessment: run.subject !== undefined,
      })
    : null
  const branchState: GitActionState = {
    status: run.status,
    hasWorktree: !refused,
    branch: run.branch,
    uncommitted: status.data?.uncommitted,
    unpushed: status.data?.unpushed,
    behind: status.data?.behind,
    ahead: status.data?.ahead,
    remote: repo.data?.info?.remote,
    forge: forge ?? null,
    prUrl,
    prStatus,
    prConflicting: prEntry.conflicting,
    agentBlocked: agentBlockedBy ? (agentReason ?? 'the agent cannot be reached') : undefined,
    assessment: run.subject !== undefined,
  }
  const action = trunkBranch ? trunkBranchGitActionPolicy(branchState, trunkBase) : gitActionPolicy(branchState)

  const pending: GitActionId | null =
    flight?.id ??
    (land.isPending ? 'land' : push.isPending ? 'push' : createPr.isPending ? (createPr.variables ? 'create-draft-pr' : 'create-pr') : null)

  const onAction = (id: GitActionId) => {
    const viaServer = Boolean(agentBlockedBy)
    if (trunk) {
      if (id === 'land') {
        if (!land.isPending) land.mutate()
        return
      }
      if (id === 'create-pr' || id === 'create-draft-pr') {
        void promptAgent(id, () => inPlacePrPrompt(id === 'create-draft-pr', trunkBase))
        return
      }
      if (id === 'update-branch') {
        void promptAgent(id, () => inPlaceUpdatePrompt(trunkBase))
        return
      }
    }
    switch (id) {
      case 'land':
        if (trunkBranch && baseRemote) {
          void promptAgent(id, () => landBranchPrompt(trunkBase, baseRemote, config.data?.requiredChecks ?? []))
        }
        break
      case 'commit':
      case 'commit-push':
        if (!viaServer) {
          const andPush = id === 'commit-push'
          void promptAgent(id, () => commitPrompt(andPush))
          break
        }
        setCommitAndPush(id === 'commit-push')
        setCommitOpen(true)
        break
      case 'push':
        if (!viaServer) void promptAgent(id, pushPrompt)
        else if (!push.isPending) push.mutate()
        break
      case 'create-pr':
      case 'create-draft-pr': {
        const draft = id === 'create-draft-pr'
        if (!viaServer) void promptAgent(id, () => createPrPrompt(draft, run.baseBranch))
        else if (!createPr.isPending) createPr.mutate(draft)
        break
      }
      case 'update-branch':
        void promptAgent(id, () => updateBranchPrompt(run.baseBranch))
        break
      case 'resolve-conflicts':
        void promptAgent(id, () => resolveConflictsPrompt(prNumber))
        break
      case 'fix-checks':
        void promptAgent(id, () => fixChecksPrompt(prNumber))
        break
    }
  }

  return {
    action: trunk ? trunkAction : run.worktreePath && !trunkBranchLoading ? action : null,
    pending,
    byAgent: !agentBlockedBy,
    onAction,
    commitOpen,
    dialogs: (
      <CommitDialog
        run={run}
        open={commitOpen}
        onOpenChange={setCommitOpen}
        andPush={commitAndPush}
        onCommitted={commitAndPush ? () => push.mutate() : undefined}
      />
    ),
  }
}

/** Whether a task's recorded base is the trunk: `main`, or `<remote>/main` for the base remote's name. */
export function basedOn(baseBranch: string | undefined, trunkBase: string, remote: string): boolean {
  return baseBranch === trunkBase || baseBranch === `${remote}/${trunkBase}`
}
