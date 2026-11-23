import { REFERENCE_STATUS_MAX, type ReferenceStatus } from '@open-mercato/cezar-api-client'

/** How many numbers of one kind one project's ref-status request may carry. The server's cap,
 *  imported rather than restated: the route 400s past it, so a second copy that drifted would turn
 *  every chip on a busy project into an error instead of a neutral chip. */
const REF_STATUS_MAX = REFERENCE_STATUS_MAX

/**
 * The numbers one request asks about, capped — **newest first, then sorted for the key**.
 *
 * Both halves matter. Sorting makes the truncation deterministic rather than render-order
 * dependent (a row must not gain and lose its status as the table re-sorts), and taking the
 * HIGHEST numbers puts the cap where it costs least: issue and PR numbers grow over a repository's
 * life, so a project with more references on screen than the cap keeps the recent ones — the rows
 * anybody is looking at — and drops the oldest, rather than the other way round. The result is
 * re-sorted ascending because the query key is built from this list and two orderings of the same
 * window must not be two cache entries.
 */
export function cappedNumbers(numbers: Iterable<number>): number[] {
  return [...numbers]
    .sort((a, b) => b - a)
    .slice(0, REF_STATUS_MAX)
    .sort((a, b) => a - b)
}

/** One chip's identity: which project's forge to ask, and about what. */
export interface ReferenceStatusRequest {
  projectId: string
  kind: 'PR' | 'Issue'
  number: number
}

/**
 * What is known about one chip — the status if we have ever learned it, AND what the request
 * covering it is doing, which are genuinely different questions.
 *
 * They were one question at first (`status | undefined`), and that was the bug behind "the chips
 * sometimes just go blank": `undefined` collapsed *still loading*, *GitHub is unreachable*, *there
 * is no such number* and *we already know this one, the batch was merely re-keyed* into one silent
 * neutral chip, with no way for the chip to say which of them had happened.
 */
export interface ReferenceStatusEntry {
  /** The last status we ever learned for this reference. Kept across refetches, re-keyed batches
   *  and forge failures — only ever REPLACED by a newer answer, never cleared by one that failed
   *  to arrive. */
  status?: ReferenceStatus
  /**
   * What the request covering this reference is doing right now:
   *  - `idle` — nothing has asked about it (no provider, or past the per-project cap);
   *  - `loading` — its request is in flight;
   *  - `ready` — the forge answered, and `status` is that answer;
   *  - `unknown` — the forge answered and does not have this number;
   *  - `unavailable` — the forge could not be reached (`reason` says why).
   */
  state: 'idle' | 'loading' | 'ready' | 'unknown' | 'unavailable'
  /** Only on `unavailable` — the server's human hint ("gh CLI not found…"). */
  reason?: string
  /**
   * Does this pull request's branch refuse to merge into its base? The second axis the status
   * cannot carry (`conflicts` in the contract), remembered on exactly the same terms as `status`.
   *
   * `undefined` means NOTHING IS KNOWN — no answer yet, or a server from before the field existed
   * — and is not the same as `false`, which is the forge having told us it merges cleanly. Only
   * `true` may paint anything.
   */
  conflicting?: boolean
  /** What the forge says this number IS, when it is not what the chip asked for: `#2104` asked as
   *  an issue that is really a pull request. Absent = the asked kind, or nothing known. */
  kind?: 'PR' | 'Issue'
}

export type ReferenceStatusLookup = (ref: ReferenceStatusRequest) => ReferenceStatusEntry
