import { isReferenceStatus } from '@/lib/reference-status'
import { type ReferenceStatus } from '@open-mercato/cezar-api-client'

/**
 * Every status this tab has ever learned, by reference — the memory that stops the chips
 * flickering.
 *
 * The queries are keyed by the WHOLE batch (`…/ref-status/40,42/12`), because a batch is what one
 * request covers. That makes the query cache exactly the wrong shape for DISPLAY: type one letter
 * into the search box and the visible set changes, which is a different key, which is a cold cache
 * entry — so every chip on screen blanked until the round trip finished, even though nothing about
 * those pull requests had changed. The same fires on the global page's 15 s index poll the moment
 * any task gains or loses a reference, and on every tab switch.
 *
 * So what is REMEMBERED is per reference, and outlives any one batch, surface or failure. Nothing
 * here is ever invented: an entry appears only when the forge answered with a status for that
 * exact number, and any later answer overwrites it. The cost is bounded staleness — a chip can
 * show the last successful answer while a new one is in flight — which is the same 60 s staleness
 * the cache already accepts, and is strictly better than blanking to a neutral chip that reads as
 * "nothing to see here".
 *
 * Module-level rather than per-hook so the sidebar, the table and the run header share one memory:
 * they routinely paint the same PR, and learning it three times would mean three flickers.
 */
export const rememberedStatuses = new Map<string, ReferenceStatus>(restoreRememberedStatuses())
/** Bounded like the server's own caches. Insertion-ordered, so the least recently learned goes. */
const REMEMBERED_MAX = 1000

export function rememberStatus(key: string, status: ReferenceStatus): void {
  if (rememberedStatuses.get(key) === status) return
  rememberedStatuses.delete(key)
  rememberedStatuses.set(key, status)
  while (rememberedStatuses.size > REMEMBERED_MAX) {
    const oldest = rememberedStatuses.keys().next().value
    if (oldest === undefined) break
    rememberedStatuses.delete(oldest)
  }
  scheduleRememberedSave()
}

/**
 * The same memory, for the conflict axis — the numbers last seen as CONFLICTING.
 *
 * A set of keys rather than a second map, because only `true` is worth carrying: the interesting
 * population is tiny (a conflicting PR is the exception), and a key's absence already means the
 * one thing `undefined` has to mean everywhere else here — nothing is known. `rememberConflict`
 * deletes on a `false` answer, so a resolved conflict stops painting on the very next response
 * rather than lingering the way an un-cleared flag would.
 */
export const rememberedConflicts = new Set<string>(restoreRememberedConflicts())

export function rememberConflict(key: string, conflicting: boolean): void {
  if (rememberedConflicts.has(key) === conflicting) return
  if (conflicting) {
    rememberedConflicts.add(key)
    while (rememberedConflicts.size > REMEMBERED_MAX) {
      const oldest = rememberedConflicts.values().next().value
      if (oldest === undefined) break
      rememberedConflicts.delete(oldest)
    }
  } else {
    rememberedConflicts.delete(key)
  }
  scheduleRememberedSave()
}

/** References whose real kind differs from the asked one (an issue ref naming a PR), so the chip
 *  keeps the PR's treatment between answers — and across a reload, beside the status it explains. */
export const rememberedKinds = new Map<string, 'PR' | 'Issue'>(restoreRememberedKinds())

export function rememberKind(key: string, kind: 'PR' | 'Issue' | undefined): void {
  if (rememberedKinds.get(key) === kind) return
  if (kind) rememberedKinds.set(key, kind)
  else rememberedKinds.delete(key)
  while (rememberedKinds.size > REMEMBERED_MAX) {
    const oldest = rememberedKinds.keys().next().value
    if (oldest === undefined) break
    rememberedKinds.delete(oldest)
  }
  scheduleRememberedSave()
}

/**
 * …and the same memory across a RELOAD, in `sessionStorage`.
 *
 * Without it a refresh repaints every chip neutral and then colours them in a beat later, which is
 * the "first we see the fallback, then it changes" flicker one level up from the one the in-memory
 * map fixed. The statuses are already on this machine; making the user watch them arrive again is
 * a choice, not a constraint.
 *
 * `sessionStorage`, not `localStorage`, and that is the safety bound: it dies with the tab, so the
 * oldest thing this can paint is from earlier in the same sitting — never a status from last week
 * shown with confidence on a cold morning. A live answer replaces it within one round trip either
 * way, and the tooltip labels a value as `last known` whenever the forge cannot be reached.
 *
 * Everything here is best-effort: private-mode quota errors, a disabled storage, a payload from a
 * future version — all degrade to the pre-persistence behaviour rather than breaking the cockpit.
 */
export const REMEMBERED_STORAGE_KEY = 'cez.reference-statuses.v1'
/** The conflict axis, under its own key rather than inside the payload above: the status file's
 *  format is read by every bundle that has ever run in this tab, and widening its entries would
 *  make an older one discard every status it found there. A key it has never heard of it simply
 *  never reads. */
export const REMEMBERED_CONFLICTS_STORAGE_KEY = 'cez.reference-conflicts.v1'
/** The real-kind overrides, under their own key for the same reason. */
const REMEMBERED_KINDS_STORAGE_KEY = 'cez.reference-kinds.v1'

/** Exported for tests: it runs once at module load, which is not a moment a test can observe. */
export function restoreRememberedStatuses(): [string, ReferenceStatus][] {
  try {
    const raw = globalThis.sessionStorage?.getItem(REMEMBERED_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is [string, ReferenceStatus] =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && isReferenceStatus(entry[1]),
    )
  } catch {
    return []
  }
}

/** Exported for tests, like its sibling. A key list, and anything else in the slot is ignored —
 *  the file is best-effort in every direction. */
export function restoreRememberedKinds(): [string, 'PR' | 'Issue'][] {
  try {
    const raw = globalThis.sessionStorage?.getItem(REMEMBERED_KINDS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is [string, 'PR' | 'Issue'] =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && (entry[1] === 'PR' || entry[1] === 'Issue'),
    )
  } catch {
    return []
  }
}

export function restoreRememberedConflicts(): string[] {
  try {
    const raw = globalThis.sessionStorage?.getItem(REMEMBERED_CONFLICTS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((key): key is string => typeof key === 'string')
  } catch {
    return []
  }
}

export let rememberedSave: ReturnType<typeof setTimeout> | undefined
function scheduleRememberedSave(): void {
  if (rememberedSave !== undefined) return
  rememberedSave = setTimeout(() => {
    rememberedSave = undefined
    try {
      globalThis.sessionStorage?.setItem(REMEMBERED_STORAGE_KEY, JSON.stringify([...rememberedStatuses]))
      globalThis.sessionStorage?.setItem(
        REMEMBERED_CONFLICTS_STORAGE_KEY,
        JSON.stringify([...rememberedConflicts]),
      )
      globalThis.sessionStorage?.setItem(REMEMBERED_KINDS_STORAGE_KEY, JSON.stringify([...rememberedKinds]))
    } catch {
    }
  }, 250)
}

/** Test-only: the memory is module-level AND persisted, so one case's statuses would leak into
 *  the next — and, without clearing the store, into the next run of the suite. */
export function __clearRememberedStatusesForTests(): void {
  rememberedStatuses.clear()
  rememberedConflicts.clear()
  rememberedKinds.clear()
  clearTimeout(rememberedSave)
  rememberedSave = undefined
  try {
    globalThis.sessionStorage?.removeItem(REMEMBERED_STORAGE_KEY)
    globalThis.sessionStorage?.removeItem(REMEMBERED_CONFLICTS_STORAGE_KEY)
    globalThis.sessionStorage?.removeItem(REMEMBERED_KINDS_STORAGE_KEY)
  } catch {
  }
}
