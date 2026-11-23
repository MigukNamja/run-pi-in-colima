import type { ProviderConnectResponse, ProviderUpdateResponse, ProviderId, ProviderStatusResponse } from '@open-mercato/cezar-api-client'
import { parseProviderStatusResponse } from '@/lib/provider-status'
import { cez, unwrap } from './transport'
import type { LoginSession, LoginSessionInput, LoginSessionStartInput } from '@open-mercato/cezar-api-client'

/**
 * Open a terminal signed in to `provider`, optionally for a NAMED account.
 *
 * `profileId` aims the login at one agent account (spec 2026-07-29-agent-profiles): the server
 * renders `CLAUDE_CONFIG_DIR=… claude /login` for it and fails closed rather than running the bare
 * command, because a terminal silently pointed at the wrong account is invisible to the user.
 * Omitted means the discovered account, which is how the Providers card has always called this.
 */
export async function connectProvider(
  provider: ProviderId,
  profileId?: string,
  reconnect?: boolean,
): Promise<ProviderConnectResponse> {
  return unwrap(
    await cez.api.v1.providers.connect.$post({
      json: { provider, ...(profileId ? { profileId } : {}), ...(reconnect ? { reconnect } : {}) },
    }),
    '/providers/connect',
  )
}

/** Start an inline sign-in (spec 2026-11-18-inline-account-reconnect). A 4xx carries `command`
 *  for the terminal fallback (hosted cockpit without `CEZ_REMOTE_AGENT_ACCOUNTS=1`). */
export async function startLoginSession(input: LoginSessionStartInput): Promise<LoginSession> {
  return unwrap(await cez.api.v1.providers.login.$post({ json: input }), '/providers/login')
}

/** A pasted code or API key, straight to the CLI. The caller must not keep `input` anywhere. */
export async function sendLoginSessionInput(sessionId: string, input: LoginSessionInput): Promise<LoginSession> {
  return unwrap(
    await cez.api.v1.providers.login[':sessionId'].input.$post({ param: { sessionId }, json: input }),
    '/providers/login/:sessionId/input',
  )
}

export async function cancelLoginSession(sessionId: string): Promise<LoginSession> {
  return unwrap(
    await cez.api.v1.providers.login[':sessionId'].$delete({ param: { sessionId } }),
    '/providers/login/:sessionId',
  )
}

/** Opens a terminal running the agent CLI's own update (`opencode upgrade`). A 409 carries
 *  `command` for the clipboard fallback, or none when the CLI cannot update itself. */
export async function updateProvider(provider: ProviderId): Promise<ProviderUpdateResponse> {
  return unwrap(
    await cez.api.v1.providers[':provider'].update.$post({ param: { provider } }),
    `/providers/${encodeURIComponent(provider)}/update`,
  )
}

export async function setProviderEnabled(
  provider: ProviderId,
  enabled: boolean,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers[':provider'].enabled.$put({
        param: { provider },
        json: { enabled },
      }),
      `/providers/${encodeURIComponent(provider)}/enabled`,
    ),
  )
}

export async function retryProviderAuth(
  provider: ProviderId,
  authFailureId: string,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers[':provider'].retry.$post({
        param: { provider },
        json: { authFailureId },
      }),
      `/providers/${encodeURIComponent(provider)}/retry`,
    ),
  )
}
