import type { AutomationsResponse, AutomationCheck, AutomationCheckQueuedResponse, AutomationLogResponse, AutomationResponse, AutomationRetryResponse, AutomationRunResponse, AutomationWork, AutomationCancelQueuedResponse, AutomationTemplatesResponse, AutomationsFile, AutomationImportInput, AutomationImportPreview, AutomationImportPreviewInput, AutomationImportResult, CreateAutomationInput, UpdateAutomationInput } from '@open-mercato/cezar-api-client'
import { queryScope } from '@open-mercato/cezar-api-client'
import { type ReadOptions, errorFor } from './errors'
import { init } from './helpers'
import { cez, readBody, unwrap } from './transport'
import type { SetAutomationReportInput } from '@open-mercato/cezar-api-client'

/** Every automation with its runtime state, latest log row and tallies, plus the forge's
 *  availability and the scheduler summary — one read, the whole page. */
export async function getAutomations(opts?: ReadOptions): Promise<AutomationsResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.$get(
      { param: { projectId: queryScope() } },
      init(opts),
    ),
    '/automations',
  )
}

/** Create a definition. Always created PAUSED unless `enable` asks for a current-time baseline. */
export async function createAutomation(input: CreateAutomationInput): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations',
  )
}

/** Link to a manager, change the mode, or `null` to unlink. Bumps no revision. */
export async function setAutomationReport(id: string, report: SetAutomationReportInput['report']): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].report.$put({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { report },
    }),
    `/automations/${encodeURIComponent(id)}/report`,
  )
}

/** Edit a definition. `expectedRevision` is the one the editor read — a stale one answers 409
 *  rather than overwriting an edit made elsewhere. */
export async function updateAutomation(
  id: string,
  input: UpdateAutomationInput,
): Promise<AutomationResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].$put({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: input,
    }),
    `/automations/${encodeURIComponent(id)}`,
  )
}

/** Enable (from a current-time baseline — existing records never launch) or pause. Two routes,
 *  because they are two acts: only one of them establishes a baseline. */
export async function setAutomationEnabled(id: string, enabled: boolean): Promise<AutomationResponse> {
  const param = { projectId: queryScope(), id: encodeURIComponent(id) }
  const label = `/automations/${encodeURIComponent(id)}/${enabled ? 'enable' : 'pause'}`
  return unwrap(
    enabled
      ? await cez.api.v1.p[':projectId'].automations[':id'].enable.$post({ param })
      : await cez.api.v1.p[':projectId'].automations[':id'].pause.$post({ param }),
    label,
  )
}

/** What a pause leaves running (#1980): the queued and active tasks of the automation's trees. */
export async function getAutomationWork(id: string): Promise<AutomationWork> {
  const label = `/automations/${encodeURIComponent(id)}/work`
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].work.$get({ param: { projectId: queryScope(), id: encodeURIComponent(id) } }),
    label,
  )
}

/** Cancel the automation's queued tasks; a queued parent with running children is kept. */
export async function cancelAutomationQueued(id: string): Promise<AutomationCancelQueuedResponse> {
  const label = `/automations/${encodeURIComponent(id)}/cancel-queued`
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id']['cancel-queued'].$post({ param: { projectId: queryScope(), id: encodeURIComponent(id) } }),
    label,
  )
}

/** Start a manual check (202) — `preview` counts matches and launches nothing, `execute` runs
 *  the poll for real. Poll `getAutomationCheck` with the returned id. */
export async function checkAutomation(
  id: string,
  mode: 'preview' | 'execute',
): Promise<AutomationCheckQueuedResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].check.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      json: { mode },
    }),
    `/automations/${encodeURIComponent(id)}/check`,
  )
}

/** One manual check's progress. Workspace-level: the check registry is the server's, not a
 *  project's — the id is the whole address. */
export async function getAutomationCheck(id: string, opts?: ReadOptions): Promise<AutomationCheck> {
  return unwrap(
    await cez.api.v1['automation-checks'][':checkId'].$get(
      { param: { checkId: encodeURIComponent(id) } },
      init(opts),
    ),
    `/automation-checks/${encodeURIComponent(id)}`,
  )
}

/** One automation's execution log — newest first, capped server-side at 100 rows. */
export async function getAutomationLog(
  id: string,
  opts?: ReadOptions,
): Promise<AutomationLogResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['automation-log'].$get(
      { param: { projectId: queryScope() }, query: { automationId: id } },
      init(opts),
    ),
    `/automation-log?automationId=${encodeURIComponent(id)}`,
  )
}

/** Relaunch a receipt stuck in `launch-error` (spec 2026-09-14 § API, kind-aware): a schedule
 *  receipt fires its occurrence again as `manual`, a GitHub one relaunches its candidate. 409 with
 *  the server's reason when the receipt is not retryable. */
export async function retryAutomationReceipt(receiptId: string): Promise<AutomationRetryResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId']['automation-log'][':receiptId'].retry.$post({
      param: { projectId: queryScope(), receiptId: encodeURIComponent(receiptId) },
    }),
    `/automation-log/${encodeURIComponent(receiptId)}/retry`,
  )
}

/** Fire a SCHEDULED automation now, by hand (spec 2026-09-14 Q10) — paused or not; neither
 *  `enabled` nor the timer changes. A GitHub automation answers 409: it runs through `check`. */
export async function runAutomationNow(id: string, expectedRevision?: number): Promise<AutomationRunResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].run.$post({
      param: { projectId: queryScope(), id: encodeURIComponent(id) },
      query: expectedRevision ? { expectedRevision: String(expectedRevision) } : {},
    }),
    `/automations/${encodeURIComponent(id)}/run`,
  )
}

/** Delete a definition. Its runs, receipts and log rows stay; the id is tombstoned. */
export async function deleteAutomation(id: string, expectedRevision?: number): Promise<void> {
  const res = await cez.api.v1.p[':projectId'].automations[':id'].$delete({
    param: { projectId: queryScope(), id: encodeURIComponent(id) },
      query: expectedRevision ? { expectedRevision: String(expectedRevision) } : {},
  })
  if (!res.ok) throw errorFor(res.status, res.statusText, await readBody(res))
}

/** An automations file (spec 2026-11-04-automations-and-config-export-import); all when `ids`
 *  is absent. Read as JSON so the cockpit names the download itself. */
export async function exportAutomations(ids?: string[]): Promise<AutomationsFile> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.export.$get({
      param: { projectId: queryScope() },
      query: ids?.length ? { ids: ids.join(',') } : {},
    }),
    '/automations/export',
  )
}

/** Plan an import — writes nothing. 400 carries the server's reason for an invalid/newer file. */
export async function previewAutomationImport(input: AutomationImportPreviewInput): Promise<AutomationImportPreview> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.import.preview.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations/import/preview',
  )
}

/** Apply the previewed plan. 409 when `planDigest` is stale or a row still has issues. */
export async function importAutomations(input: AutomationImportInput): Promise<AutomationImportResult> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.import.$post({
      param: { projectId: queryScope() },
      json: input,
    }),
    '/automations/import',
  )
}

/** The other registered projects' automations, as the editor's template palette lists them
 *  (spec 2026-09-14 Q7). Workspace-level; `exclude` keeps the calling project out. */
export async function getAutomationTemplates(exclude: string | null, opts?: ReadOptions): Promise<AutomationTemplatesResponse> {
  return unwrap(
    await cez.api.v1.workspace['automation-templates'].$get(
      { query: exclude ? { exclude } : {} },
      init(opts),
    ),
    '/workspace/automation-templates',
  )
}
