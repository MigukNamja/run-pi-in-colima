import { useProjectScope } from './project-scope-context'
import { type GithubRefStatusData, type ReferenceStatus } from '@open-mercato/cezar-api-client'
import { useHealth } from './queries-health'
import { type ReferenceStatusRequest } from './queries-ref-status-types'
import { rememberStatus } from './queries-ref-status-store'

/**
 * The project a surface's references belong to, named the way the REST of the cockpit names it.
 *
 * `useProjectScope()` answers `null` when unscoped, and the obvious fallback — the `'default'`
 * alias every project-scoped route accepts — is a trap HERE specifically. The global Tasks page
 * keys each chip by its run's real `projectId`, because its rows span the registry. A surface
 * keying the same pull request as `default` remembers it under a second name: the two never see
 * each other's answer, they fetch it twice, and a status updated on one stays stale on the other.
 *
 * Health knows which project `default` actually is. Undefined until it answers, which leaves
 * chips neutral for that moment rather than writing an entry under a name nothing else uses.
 */
export function useReferenceProjectId(): string | undefined {
  const scope = useProjectScope()
  const health = useHealth()
  return scope.projectId ?? health.data?.bootProject
}

/**
 * Adopt statuses that arrived with something else — today, the cross-project run index, which
 * ships whatever the server already had cached for the references its rows carry.
 *
 * This is the cheapest possible version of the whole feature: no request, no round trip, and the
 * chips are coloured in the same paint as the rows rather than a beat later. What it does NOT do
 * is replace the fetch — the index answers from cache only, so a reference the server has never
 * looked up is simply absent here, and `useReferenceStatuses` still goes and asks.
 *
 * Seeding the memory rather than rendering from the payload directly, and that is the point: the
 * memory is already what every chip reads, and every other path (a batch response, a re-key, a
 * reload) writes to it. One place to look, one precedence — a later real answer overwrites a
 * seeded one exactly as it overwrites any other.
 */
export function rememberReferenceStatuses(
  byProject: Record<string, { prs: Record<number, ReferenceStatus>; issues: Record<number, ReferenceStatus> }>,
): void {
  for (const [projectId, buckets] of Object.entries(byProject)) {
    for (const [number, status] of Object.entries(buckets.prs)) {
      rememberStatus(refStatusKey({ projectId, kind: 'PR', number: Number(number) }), status)
    }
    for (const [number, status] of Object.entries(buckets.issues)) {
      rememberStatus(refStatusKey({ projectId, kind: 'Issue', number: Number(number) }), status)
    }
  }
}

/**
 * When to ask about a batch again — the server's answer, obeyed.
 *
 * The cockpit deliberately has no opinion here. Whether a status can still move is forge
 * semantics, and those live server-side next to the cache that decides whether asking would even
 * reach GitHub; a second copy in the cockpit was two tables of constants that had to agree with
 * nothing enforcing it. `null` means "nothing in this answer can change" — a table of merged pull
 * requests schedules nothing at all.
 *
 * The fallback covers only the shapes where there is no answer to obey yet: still loading, or a
 * transport error, where react-query's `retry` owns the immediate attempt and this is just the
 * backstop that keeps the query from going silent forever.
 */
const REF_STATUS_FALLBACK_MS = 5 * 60_000

export function refStatusRecheckAfter(data: GithubRefStatusData | undefined): number | null {
  if (!data) return REF_STATUS_FALLBACK_MS
  return data.recheckAfterMs
}

export const refStatusKey = (ref: ReferenceStatusRequest) => `${ref.projectId}\u0000${ref.kind}#${ref.number}`
