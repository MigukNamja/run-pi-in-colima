import { type GithubRefStatusData, type ReferenceStatus } from '@open-mercato/cezar-api-client'
import { cappedNumbers, type ReferenceStatusEntry, type ReferenceStatusRequest } from './queries-ref-status-types'
import { rememberedStatuses, rememberedConflicts, rememberedKinds } from './queries-ref-status-store'

export interface LearnedStatus {
  key: string
  status: ReferenceStatus
  conflicting: boolean | undefined
  kind: 'PR' | 'Issue' | undefined
}

export interface RefGroup {
  projectId: string
  prs: number[]
  issues: number[]
}

export function groupReferences(refs: readonly ReferenceStatusRequest[]): RefGroup[] {
  const byProject = new Map<string, { prs: Set<number>; issues: Set<number> }>()
  for (const ref of refs) {
    const bucket = byProject.get(ref.projectId) ?? { prs: new Set<number>(), issues: new Set<number>() }
    bucket[ref.kind === 'PR' ? 'prs' : 'issues'].add(ref.number)
    byProject.set(ref.projectId, bucket)
  }
  return [...byProject.entries()].map(([projectId, bucket]) => ({
    projectId,
    prs: cappedNumbers(bucket.prs),
    issues: cappedNumbers(bucket.issues),
  }))
}

export function askedRefs(group: RefGroup): ReferenceStatusRequest[] {
  return [
    ...group.prs.map((number) => ({ projectId: group.projectId, kind: 'PR' as const, number })),
    ...group.issues.map((number) => ({ projectId: group.projectId, kind: 'Issue' as const, number })),
  ]
}

interface RefResult {
  data?: GithubRefStatusData
  isError: boolean
  error: unknown
}

export function resolveEntry(
  ref: ReferenceStatusRequest,
  key: string,
  result: RefResult,
  learned: LearnedStatus[],
): ReferenceStatusEntry {
  const remembered = rememberedStatuses.get(key)
  const rememberedConflict = rememberedConflicts.has(key) ? true : undefined
  const rememberedKind = rememberedKinds.get(key)
  const kindOf = rememberedKind ? { kind: rememberedKind } : {}
  const tail = {
    ...(remembered ? { status: remembered } : {}),
    ...(rememberedConflict ? { conflicting: true } : {}),
    ...kindOf,
  }
  const data = result.data
  if (data?.available) return readyEntry(ref, key, data, remembered, rememberedConflict, learned)
  if (data) return { state: 'unavailable', reason: data.reason, ...tail }
  if (result.isError) {
    return { state: 'unavailable', reason: result.error instanceof Error ? result.error.message : undefined, ...tail }
  }
  return { state: 'loading', ...tail }
}

function readyEntry(
  ref: ReferenceStatusRequest,
  key: string,
  data: Extract<GithubRefStatusData, { available: true }>,
  remembered: ReferenceStatus | undefined,
  rememberedConflict: true | undefined,
  learned: LearnedStatus[],
): ReferenceStatusEntry {
  const status = data.prs[ref.number] ?? data.issues[ref.number]
  if (!status) {
    const rememberedKind = rememberedKinds.get(key)
    return { state: 'unknown', ...(remembered ? { status: remembered } : {}), ...(rememberedKind ? { kind: rememberedKind } : {}) }
  }
  const conflicting = data.conflicts ? data.conflicts.includes(ref.number) : undefined
  const real = data.prs[ref.number] ? 'PR' : 'Issue'
  const kind = real === ref.kind ? undefined : real
  learned.push({ key, status, conflicting, kind })
  return {
    state: 'ready',
    status,
    ...((conflicting ?? rememberedConflict) ? { conflicting: true } : {}),
    ...(kind ? { kind } : {}),
  }
}
