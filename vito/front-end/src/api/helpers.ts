import { type ReadOptions, errorFor } from './errors'
import { readBody, send } from './transport'

/**
 * Apply this module's answer contract to a Response the typed client produced.
 *
 * Same three outcomes as `request()`: a non-2xx becomes an `ApiError` carrying the server's own
 * message, a non-JSON body becomes an `ApiError` naming the URL, anything else is the parsed
 * value — whose type the caller gets from the route, not from a hand-written declaration.
 */
/** The per-request options `hc` takes, from this module's `ReadOptions`. */
export const init = (opts?: ReadOptions) => ({ init: { signal: opts?.signal } })

/**
 * For the endpoints that answer `text/plain` (diffs, the handoff journal).
 *
 * These say so in `Accept`. Two of the server's routes now negotiate the representation from that
 * header when no query flag decides it (`/repo/commit/:sha`, `/runs/:id/files`), and a reader that
 * wants text should ASK for text rather than rely on a default — `fetch` would otherwise send
 * `*<slash>*`, which those routes deliberately read as "no preference". None of the callers here
 * is on a negotiating route today; the header is what keeps that true if one ever moves.
 */
export async function requestText(path: string, init: RequestInit = {}): Promise<string> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'text/plain')
  const res = await send(path, { ...init, headers })
  const body = await readBody(res)
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  return body
}

export const runPath = (id: string, suffix = ''): string => `/runs/${encodeURIComponent(id)}${suffix}`

/**
 * The Fetch standard's ceiling on the TOTAL body of all in-flight `keepalive` requests. Past it
 * the browser REJECTS the request outright — so a long draft asked to fly `keepalive` would be
 * the one draft guaranteed not to be saved. Deliberately under the 64 KiB spec figure: other
 * `keepalive` requests share the same allowance.
 */
export const KEEPALIVE_BODY_MAX = 56 * 1024
