import type { SkillsUpdateState, SelfUpdateDevelopment, SelfUpdateStatus, UpdateChannel } from '@open-mercato/cezar-api-client'
import { type ReadOptions } from './errors'
import { init } from './helpers'
import { cez, unwrap } from './transport'

/** Cached Open Mercato update state for one registered project. The GET is immediate; the
 * server may start a stale detection-only refresh after taking its snapshot. */
export async function getSkillsUpdate(
  projectId: string,
  opts?: ReadOptions,
): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].$get({ query: { projectId } }, init(opts)),
    `/workspace/skills-update?projectId=${encodeURIComponent(projectId)}`,
  )
}

/** Force a bounded detection pass. The browser supplies identity only, never executable input. */
export async function checkSkillsUpdate(projectId: string): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].check.$post({ json: { projectId } }),
    '/workspace/skills-update/check',
  )
}

/** Apply the server-owned, lock-authorized update set. Identity is the only browser input. */
export async function applySkillsUpdate(projectId: string): Promise<SkillsUpdateState> {
  return unwrap(
    await cez.api.v1.workspace['skills-update'].apply.$post({ json: { projectId } }),
    '/workspace/skills-update/apply',
  )
}

/** cezar's own update state: install kind, channel, what the registry has, installed versions
 *  and the in-flight job. The GET answers the cached registry view and refreshes it behind. */
export async function getSelfUpdate(opts?: ReadOptions): Promise<SelfUpdateStatus> {
  return unwrap(await cez.api.v1.workspace['self-update'].$get({}, init(opts)), '/workspace/self-update')
}

/** Force a registry round trip. */
export async function refreshSelfUpdate(): Promise<SelfUpdateStatus> {
  return unwrap(await cez.api.v1.workspace['self-update'].refresh.$post({}), '/workspace/self-update/refresh')
}

/** The development channel's pickers: cezar worktrees and open PRs with a preview build. */
export async function getSelfUpdateDevelopment(opts?: ReadOptions & { refresh?: boolean }): Promise<SelfUpdateDevelopment> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].development.$get({ query: opts?.refresh ? { refresh: '1' } : {} }, init(opts)),
    '/workspace/self-update/development',
  )
}

/** Persist the release channel (`stable`, `nightly` or `development`) in `~/.cezar/config.json`. */
export async function setSelfUpdateChannel(channel: UpdateChannel): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].channel.$put({ json: { channel } }),
    '/workspace/self-update/channel',
  )
}

/** Install `version`, activate it and restart. A version string is the only browser input. */
export async function applySelfUpdate(version: string): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].apply.$post({ json: { version } }),
    '/workspace/self-update/apply',
  )
}

/** "Update when idle": the server applies `version` once no task is running or queued. */
export async function scheduleSelfUpdate(version: string): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].apply.$post({ json: { version, whenIdle: true } }),
    '/workspace/self-update/apply',
  )
}

export async function cancelScheduledSelfUpdate(): Promise<SelfUpdateStatus> {
  return unwrap(
    await cez.api.v1.workspace['self-update'].scheduled.$delete({}),
    '/workspace/self-update/scheduled',
  )
}
