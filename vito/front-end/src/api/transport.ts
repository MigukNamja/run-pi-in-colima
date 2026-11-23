import { API_PREFIX, apiPath, createCezarClient, getApiBaseUrl, getApiScope } from '@open-mercato/cezar-api-client'
import type { OkJson } from '@open-mercato/cezar-api-client'
import type { ClientResponse } from 'hono/client'
import type { ResponseFormat } from 'hono/types'
import type { AppType } from '@open-mercato/cezar/app-type'
import { SID_HEADER, sid } from '@/lib/sid'
import { noteFailedRequest } from '@/lib/failed-request'
import { ApiError, errorFor, parseJson } from './errors'
import { BUILD_HEADER, noteServerBuild } from '@/lib/build-identity'
import { answeredByCezar, connectionStatus, nativeConnectionStatus } from './connection-status'

/**
 * The typed client over the same service (`@open-mercato/cezar-api-client`).
 *
 * Routes are being moved onto this one at a time. What it buys is compile-time checking of the
 * path, the request body and the response shape against the server's OWN handlers — the thing
 * the hand-written DTOs in this package approximate by hand and can drift from.
 *
 * It does NOT replace this module. `client.ts` stays the boundary: it owns `ApiError` (with the
 * server's own words), the credentials policy, and the non-JSON-body case. The typed client
 * only builds and sends the request; `unwrap` applies the same answer contract to whatever
 * comes back, so a migrated call behaves identically to a hand-written one.
 *
 * Not every route is ready. A handler that returns a loose type (`/health` answers
 * `Record<string, unknown>`) infers a weaker response than the DTO it replaces, so those wait
 * until the server tightens its own return types.
 */
export const cez = createCezarClient<AppType>({
  fetch: (input: string | URL | Request, init?: RequestInit) =>
    fetchOrThrow(withApiBase(String(input)), init),
}) as ReturnType<typeof createCezarClient<AppType>> & { api: any }

/**
 * Prefix a root-relative URL the typed client built with the configured service origin.
 *
 * Also the one place the two request paths are reconciled on the wire. `hc` appends a `?` for
 * any `query` argument it is given, even one whose every value was optional and absent — an
 * equivalent URL, but not the one `apiPath` writes, and the stubs in this app's tests match on
 * the path they see.
 */
function withApiBase(url: string): string {
  const path = unscoped(url.endsWith('?') ? url.slice(0, -1) : url)
  return path.startsWith('/') ? `${getApiBaseUrl()}${path}` : path
}

/** The scoped spelling `hc` always builds for a project-scoped route, with no project mounted. */
const DEFAULT_SCOPE = `${API_PREFIX}/p/default`

/**
 * Drop the `/p/default` segment when no project scope is active.
 *
 * `hc` paths are static: a project-scoped route is spelled `p[':projectId']` at every call site
 * and the active scope goes in as `queryScope()`, which answers `'default'` when there is none.
 * That keeps ONE code path per call (the alternative was a branch per call), and the server
 * reserves `default` as the alias for the boot project, so both spellings reach the same handler.
 *
 * They are not the same URL, though, and this module's other half (`apiPath`) emits the
 * unprefixed one when unscoped. Normalising here — the single point every typed-client request
 * passes through — is what keeps an unscoped request byte-identical whichever half sent it, so
 * migrating a route never moves it on the wire.
 */
function unscoped(url: string): string {
  if (getApiScope() !== null || !url.startsWith(DEFAULT_SCOPE)) return url
  const rest = url.slice(DEFAULT_SCOPE.length)
  return rest === '' || rest.startsWith('/') || rest.startsWith('?') ? `${API_PREFIX}${rest}` : url
}

/**
 * Accepts a route that answers more than one FORMAT — `/repo/commit/:sha` serves a structured
 * payload or a raw blob on the same path, `/runs/:id/files` a listing or image bytes — and reads
 * the JSON branch. `OkJson` keeps that from becoming a hole: a route with no JSON branch at all
 * resolves to a branded error type rather than to `never`, which would have been assignable to
 * every caller's declared return type and failed only at runtime.
 */
/**
 * A response's body, where a connection that drops AFTER the headers is the same `ApiError(0)` as
 * one that never answered — not the bare `TypeError: Failed to fetch` it would otherwise escape
 * `fetchOrThrow` as (telemetry 2e454012), unreported and never retried.
 */
export async function readBody(res: { text(): Promise<string>; url: string }): Promise<string> {
  try {
    return await res.text()
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    noteFailedRequest(res.url, undefined, 0, undefined, cause)
    throw new ApiError(0, `cannot reach the cezar server (${res.url})`, { cause })
  }
}

export async function unwrap<R extends ClientResponse<unknown, number, ResponseFormat>>(
  res: R,
  label: string,
): Promise<OkJson<R>> {
  const body = await readBody(res)
  if (!res.ok) throw errorFor(res.status, res.statusText, body)
  const parsed = parseJson(body)
  if (parsed === undefined) {
    throw new ApiError(res.status, `the cezar server answered ${label} with a non-JSON body`)
  }
  return parsed as OkJson<R>
}

/**
 * The `safeParse` half of a contract schema, spelled structurally.
 *
 * Keeps this package free of a direct `zod` dependency: the schemas arrive through the
 * api-client barrel as runtime values (`contract-pipeline.test.ts` pins that), and this is the
 * only part of them `unwrapValidated` uses.
 */
type ResponseValidator<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false }
}

/**
 * `unwrap`, plus the shape check its cast cannot make.
 *
 * `unwrap` ends in `parsed as OkJson<R>` — a compile-time claim about a body the server sent at
 * runtime. For most routes the claim is harmless: a caller reading a missing field gets
 * `undefined` and renders nothing. The history routes are different — `useRunHistory` iterates
 * `page.events`, so a 200 whose body is not a page throws a `TypeError` mid-render and takes the
 * session view down with it, bypassing the hook's own full-replay fallback (which only triggers
 * on a REJECTED query). Validating here turns that body into the same `ApiError` a non-JSON body
 * already produces, so the malformed case degrades exactly like the unreachable one.
 *
 * Its own server cannot produce such a body (`contract-parity.test.ts` pins both response types
 * to these schemas) — this guards the boundary against a proxy, a stale server, or a stub.
 */
export async function unwrapValidated<R extends ClientResponse<unknown, number, ResponseFormat>>(
  res: R,
  label: string,
  schema: ResponseValidator<OkJson<R>>,
): Promise<OkJson<R>> {
  const status = res.status
  const parsed = await unwrap(res, label)
  const result = schema.safeParse(parsed)
  if (!result.success) {
    throw new ApiError(status, `the cezar server answered ${label} with an unexpected body`)
  }
  return result.data
}

/**
 * The one `fetch` both request paths go through — hand-written and typed alike.
 *
 * Shared rather than duplicated because the two behaviours below are the contract, and a
 * migrated route that quietly lost either of them would be a regression nobody sees until a
 * server is down:
 *
 * - **Credentials.** Remote installations are commonly behind reverse-proxy Basic Auth, and
 *   every background query/mutation must reuse that authenticated browser session just like
 *   navigation does. `include` is harmless for the root-relative, same-origin paths used here.
 * - **Unreachable is an `ApiError`, not a `TypeError`.** The request never got an answer — not
 *   an HTTP failure, hence status 0 — but callers get one error type either way instead of two.
 *   An abort is re-thrown untouched: that is the caller cancelling, not the server failing.
 */
async function fetchOrThrow(url: string, init?: RequestInit): Promise<Response> {
  try {
    const headers = new Headers(init?.headers)
    headers.set(SID_HEADER, sid())
    const res = await fetch(url, { ...init, headers, credentials: 'include' })
    noteServerBuild(res.headers?.get(BUILD_HEADER) ?? null)
    nativeConnectionStatus.fromResponse(res)
    connectionStatus.requestSettled(answeredByCezar(res.status))
    if (!res.ok) noteFailedRequest(url, init?.method, res.status, init?.body)
    return res
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    connectionStatus.requestSettled(false)
    noteFailedRequest(url, init?.method, 0, init?.body, cause)
    throw new ApiError(0, `cannot reach the cezar server (${url})`, { cause })
  }
}

export async function send(path: string, init: RequestInit): Promise<Response> {
  return fetchOrThrow(apiPath(path), init)
}
