import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getGroup, getRunArtifacts, getImpactForSubject, getProjectAssets, impactSubjectKey, startImpact, getRunArtifactText } from './client'
import { type ImpactSubjectInput, type StartImpactInput } from '@open-mercato/cezar-api-client'
import { queryKeys } from './queries-keys'

/** A run's published artifacts. Kept live by the `artifacts` SSE frame, which REPLACES this
 *  answer (global-events.tsx) — so no polling here. */
export function useRunArtifacts(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.artifacts(id ?? ''),
    queryFn: ({ signal }) => getRunArtifacts(id as string, { signal }),
    enabled: Boolean(id),
    retry: false,
  })
}

/** A markdown/JSON artifact's text, for the Assets view. */
export function useRunArtifactText(id: string, name: string | undefined, updatedAt: string | undefined) {
  return useQuery({
    queryKey: queryKeys.runs.artifactText(id, name ?? '', updatedAt ?? ''),
    queryFn: ({ signal }) => getRunArtifactText(id, name as string, { signal }),
    enabled: name !== undefined && updatedAt !== undefined,
    retry: false,
    staleTime: Infinity,
  })
}

/** "Open impact" for a PR or a spec (spec 2026-10-22-html-artifacts-and-impact § UI/UX). Kept live
 *  without polling: the `artifacts` SSE frame patches its listing, and the run's status is read
 *  from the stream-patched runs list by the control. */
export function useImpactForSubject(subject: ImpactSubjectInput | null) {
  return useQuery({
    queryKey: queryKeys.runs.impactSubject(subject ? impactSubjectKey(subject) : ''),
    queryFn: ({ signal }) => getImpactForSubject(subject as ImpactSubjectInput, { signal }),
    enabled: subject !== null,
    retry: false,
  })
}

/** Every artifact across the project's runs (the project Assets page). Event-driven, never a
 *  poll: the `artifacts` frame invalidates it, and it sits under `runs` for the reconnect reconcile. */
export function useProjectAssets() {
  return useQuery({
    queryKey: queryKeys.runs.projectAssets,
    queryFn: ({ signal }) => getProjectAssets({ signal }),
    retry: false,
  })
}

/** `POST /impact`; refreshes that subject's answer so the control flips to Assessing… at once. */
export function useStartImpact() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: StartImpactInput) => startImpact(input),
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.impactSubject(impactSubjectKey(input.subject)) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.list() })
    },
  })
}

/** The variant-compare data for `/compare/:groupId` (spec 010). Freshness while variants are
 *  still running is the ROUTE's concern: the group endpoint is not on the SSE stream, so the
 *  compare view invalidates this key when the run list (which IS stream-patched) shows a member
 *  changing state — no polling, per the sync doctrine. */
export function useGroup(groupId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.groups.detail(groupId ?? ''),
    queryFn: ({ signal }) => getGroup(groupId as string, { signal }),
    enabled: Boolean(groupId),
  })
}
