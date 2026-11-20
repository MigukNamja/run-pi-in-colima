import { deferredAlreadyStartedSchema } from '@open-mercato/cezar-api-client'

/**
 * A failed API call.
 *
 * `message` is the server's `{ error }` verbatim wherever it sent one, because it writes those
 * for the person reading them — "run is active — cancel it first", "no terminal emulator
 * found". Rewording them here would be inventing a worse error. The extras are the fields the
 * server pairs with specific 409s so the UI can offer the manual way out.
 */
export class ApiError extends Error {
  /** HTTP status, or 0 when the request never reached the server (offline, server stopped). */
  readonly status: number
  /** `POST /api/runs/:id/pr`: the `git merge <branch>` to run by hand when the PR failed. */
  readonly manual?: string
  /** `POST /api/runs/:id/open-in-cli`: the resume command, when no terminal could be opened. */
  readonly command?: string
  /** A cancellation lost to launch; links survive removal of the scheduled entry. */
  readonly runIds?: import('@open-mercato/cezar-api-client').DeferredAlreadyStarted['runIds']
  /** `POST /api/workflows`: the file is already there — the caller may retry with `overwrite`. */
  readonly exists?: boolean

  constructor(
    status: number,
    message: string,
    extras: { manual?: string; command?: string; exists?: boolean; runIds?: import('@open-mercato/cezar-api-client').DeferredAlreadyStarted['runIds']; cause?: unknown } = {},
  ) {
    super(message, extras.cause !== undefined ? { cause: extras.cause } : undefined)
    this.name = 'ApiError'
    this.status = status
    this.manual = extras.manual
    this.command = extras.command
    this.exists = extras.exists
    this.runIds = extras.runIds
  }
}

export type ReadOptions = {
  /** Wired to TanStack Query's per-query signal, so an unmounted view stops its fetch. */
  signal?: AbortSignal
}

type Json = Record<string, unknown>

/** JSON.parse that answers "not JSON" instead of throwing — an error body is untrusted input:
 *  a proxy's HTML 502 page is as likely as the server's own `{ error }`. */
export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown
  } catch {
    return undefined
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Build the ApiError for a non-2xx, preferring the server's own message. */
/** A 413 with no `{ error }` is a proxy's page — cezar's own answers are JSON (#1735). */
const PAYLOAD_TOO_LARGE_MESSAGE =
  'the request was too large for the server, or for a proxy in front of it — attach fewer or smaller files, or raise the proxy body limit (nginx: client_max_body_size 32m)'

export function errorFor(status: number, statusText: string, body: string): ApiError {
  const parsed = parseJson(body)
  const json: Json = parsed && typeof parsed === 'object' ? (parsed as Json) : {}
  const message =
    str(json.error) ??
    (status === 413 ? PAYLOAD_TOO_LARGE_MESSAGE : `${status} ${statusText || 'request failed'}`.trim())
  const started = status === 409 ? deferredAlreadyStartedSchema.safeParse(parsed) : undefined
  return new ApiError(status, message, {
    ...(started?.success ? { runIds: started.data.runIds } : {}),
    manual: str(json.manual),
    command: str(json.command),
    exists: typeof json.exists === 'boolean' ? json.exists : undefined,
  })
}
