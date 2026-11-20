import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { getHealth, getOpenTargets } from './client'
import { useProjectScope } from './project-scope-context'
import { githubRepoBase } from '@/lib/tasks-table'
import { type HealthResponse } from '@open-mercato/cezar-api-client'
import { subscribeTopic } from './ws'
import { queryKeys } from './queries-keys'
import { useProjects } from './queries-projects'

/**
 * The ONE session-long `health` topic subscription. Call it exactly once, at the app root
 * (`GlobalEventsProvider`) — never from `useHealth`.
 *
 * Health is a SESSION-GLOBAL signal: it feeds the always-present shell (the repo/branch chip,
 * the version chip, forge/inbox nav gating, the Tools menu), so its demand is the whole session,
 * not any one view. Subscribing per `useHealth` consumer instead would tie that global signal to
 * ~15 component lifecycles — the topic would flap `subscribe`/`unsubscribe` on every mount,
 * unmount and StrictMode remount, and would drop entirely for any instant no consumer happened
 * to be mounted. One root-level subscription keeps local cockpits live continuously, so they are
 * always notified when health changes; remote cockpits stay on authenticated HTTP because browser
 * WebSocket cannot carry proxy credentials explicitly. The `useHealth` readers below just read
 * the cache either transport fills.
 *
 * The cache key is read inside the callback (`queryKeys.health` is a scope-aware getter), so a
 * project switch routes each pushed snapshot to the active scope's cache without re-subscribing.
 */
export function useHealthSubscription(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    let releaseTopic: (() => void) | undefined

    const syncTransport = (): void => {
      const health = queryClient.getQueryData<HealthResponse>(queryKeys.health)
      const local = health?.capabilities?.localHandoff === true
      if (local && releaseTopic === undefined) {
        releaseTopic = subscribeTopic('health', (data) => {
          queryClient.setQueryData(queryKeys.health, data as HealthResponse)
        })
      } else if (!local && releaseTopic !== undefined) {
        releaseTopic()
        releaseTopic = undefined
      }
    }

    syncTransport()
    const releaseCache = queryClient.getQueryCache().subscribe(syncTransport)
    return () => {
      releaseCache()
      releaseTopic?.()
    }
  }, [queryClient])
}

/** Version + update check + repo/branch + tool probes. Feeds the sidebar's repo and version
 *  chips and (Step 4.2) the Tools menu.
 *
 * A pure read: the HTTP query is the authoritative bootstrap and the reconcile target
 * (global-events.tsx invalidates it on reconnect/visibility), and live updates arrive by the
 * one local-only `useHealthSubscription` at the root folding pushed `/api/v1/ws` frames into this same cache
 * (#369 — this replaced the old 5 s `refetchInterval` per tab; the one timer left is the remote
 * forge recheck below, #1412). Safe to call from as many
 * components as need health; they all read one cache and none of them touches the socket. */
export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => getHealth({ signal }),
    refetchInterval: (query) => healthRecheckInterval(query.state.data),
  })
}

/** How often a remote cockpit re-reads health while its forge probe is unresolved (#1412). */
export const FORGE_RECHECK_MS = 30_000

/**
 * Remote cockpits get no health push (`useHealthSubscription` is local-only), so a forge probe
 * that was cold or failing when health was read would stay that way until a reload — hiding PR
 * actions long after GitHub answered (#1412). Re-read only while a recognized forge is unconfirmed.
 */
export function healthRecheckInterval(health: HealthResponse | undefined): number | false {
  if (health?.capabilities?.localHandoff !== false) return false
  return health.forge != null && health.forge.available !== true ? FORGE_RECHECK_MS : false
}

/**
 * The GitHub web root (`https://github.com/owner/repo`) of the project currently on screen, or
 * undefined when it cannot be proven — the only authority `taskIssueUrl` may synthesize a link
 * against (#526).
 *
 * The boot-project guard is the load-bearing part. `/health` is WORKSPACE-level (project-scope.ts
 * `WORKSPACE_LEVEL`): the server always builds it from `bootRoot`, so its `repo.remote` names the
 * project cezar launched in, whichever project the URL is scoped to. Handing a non-boot project's
 * task a link built from the boot project's repo would point at a completely different repository
 * — the same wrong-link defect #526 exists to kill.
 *
 * The per-project remote that guard was waiting for already exists: the registry serves each
 * project's own `repoUrl` (rebuilt server-side from the parsed remote, credentials stripped), and
 * it is what All tasks builds every cross-project chip from. Reading it here is what stops the
 * SAME task from showing a linked chip on `/tasks` and inert text on its own page — which is how
 * this was found: a declared PR was a dead `#901` in the task view and a working link one screen
 * over. Health stays the fallback, and stays boot-only, so an unregistered boot folder (or a
 * registry that has not loaded yet) keeps answering exactly as before.
 */
export function useProjectRepoBase(): string | undefined {
  const health = useHealth().data
  const projects = useProjects().data?.projects
  const { projectId } = useProjectScope()
  const scopedId = projectId ?? health?.bootProject
  const registered = scopedId === undefined ? undefined : projects?.find((project) => project.id === scopedId)
  if (registered?.repoUrl) return registered.repoUrl
  const isBootProject = projectId === null || projectId === health?.bootProject
  return isBootProject ? githubRepoBase(health?.repo?.remote, health?.forge?.kind === 'github') : undefined
}

/** The local "Open in…" targets (#open-in). Machine-level and stable, so it caches broadly;
 *  empty in hosted mode. */
export function useOpenTargets() {
  return useQuery({
    queryKey: queryKeys.openTargets,
    queryFn: ({ signal }) => getOpenTargets({ signal }),
    staleTime: 5 * 60_000,
  })
}
