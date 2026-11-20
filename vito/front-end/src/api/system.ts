import type { HealthResponse, LaunchKeyResponse, ProviderStatusResponse, ModelDiscoveryRunner, RunnerModelCatalogResponse, StarCountPayload, DesignProxyRequest, DesignProxyResponse, SetTelemetryConsentInput, TelemetryConsentPayload } from '@open-mercato/cezar-api-client'
import { parseProviderStatusResponse } from '@/lib/provider-status'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Version, update check, repo/branch, and the tool probes behind the Tools menu. */
export async function getHealth(opts?: ReadOptions): Promise<HealthResponse> {
  return unwrap(await cez.api.v1.health.$get({}, init(opts)), '/health')
}

/** cezar's own GitHub star count, behind the sidebar's ⭐ ask. Workspace-level: the number is
 *  about cezar, never about the project on screen. `available: false` is the ordinary offline
 *  answer and the chip renders nothing for it. */
export async function getStarCount(opts?: ReadOptions): Promise<StarCountPayload> {
  return unwrap(await cez.api.v1['star-count'].$get({}, init(opts)), '/star-count')
}

/**
 * The Design Mode proxy origin for a loopback dev server (`POST /api/v1/preview/design-proxy`).
 * Idempotent, so the Preview tab asks before every load instead of tracking whether its proxy is
 * still alive. Workspace-level — the dev server belongs to the machine, not to the project.
 */
export async function openDesignProxy(input: DesignProxyRequest): Promise<DesignProxyResponse> {
  return unwrap(await cez.api.v1.preview['design-proxy'].$post({ json: input }), '/preview/design-proxy')
}

/** The opt-in telemetry answer (`~/.cezar/config.json`), behind the consent bar and
 *  Settings → Privacy. */
export async function getTelemetryConsent(opts?: ReadOptions): Promise<TelemetryConsentPayload> {
  return unwrap(await cez.api.v1.telemetry.consent.$get({}, init(opts)), '/telemetry/consent')
}

export async function putTelemetryConsent(input: SetTelemetryConsentInput): Promise<TelemetryConsentPayload> {
  return unwrap(await cez.api.v1.telemetry.consent.$put({ json: input }), '/telemetry/consent')
}

/** Host-local catalog for one discovery runner (`claude`, `codex`, `opencode`, `cursor` — #794, #784).
 *  Workspace-level: one CLI/account serves every project. */
export async function getRunnerModels(
  runner: ModelDiscoveryRunner,
  opts?: ReadOptions,
): Promise<RunnerModelCatalogResponse> {
  return unwrap(await cez.api.v1.models.$get({ query: { runner } }, init(opts)), '/models')
}

/** Host-local authentication state shared by every project. */
export async function getProviderStatus(
  refresh = false,
  opts?: ReadOptions,
): Promise<ProviderStatusResponse> {
  return parseProviderStatusResponse(
    await unwrap(
      await cez.api.v1.providers.status.$get(
        { query: refresh ? { refresh: '1' } : {} },
        init(opts),
      ),
      '/providers/status',
    ),
  )
}

/** The bookmarklet auto-start secret (spec 011). Fetched to compare against `/new?key=` —
 *  never rendered, never logged, never put back into a URL. */
export async function getLaunchKey(opts?: ReadOptions): Promise<LaunchKeyResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['launch-key'].$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/launch-key',
  )
}
