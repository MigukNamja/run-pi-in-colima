

/**
 * Workspace-level keys — deliberately NOT scope-led: there is one project registry no matter
 * which project is active, and the `/p/:projectId` route gate reads it while the scope is
 * still being decided, so a scope-dependent key would chase its own tail (mount provider →
 * scope changes → key changes → data gone → provider unmounts).
 */
export const workspaceQueryKeys = {
  dashboard: ['workspace', 'dashboard'] as const,
  models: (runner: string) => ['workspace', 'models', runner] as const,
  providerStatus: ['workspace', 'providers', 'status'] as const,
  agentSetup: ['workspace', 'providers', 'setup'] as const,
  projects: ['workspace', 'projects'] as const,
  /** `GET /api/projects/github-owners` — the new-project dialog's owner picker. */
  githubOwners: ['workspace', 'github-owners'] as const,
  /** `POST/GET/DELETE /api/v1/github/login` — the device flow cezar runs for the user. */
  githubLogin: ['workspace', 'github-login'] as const,
  /** `GET /api/v1/fs/repos` — the first-run "Pick a project" list. */
  repoSuggestions: ['workspace', 'repo-suggestions'] as const,
  /** The cross-project task index behind ⌘K. Workspace-led for the same reason the registry is:
   *  it answers for every project at once, so no scope owns it. */
  runsIndex: ['workspace', 'runs-index'] as const,
  /** `~/.cezar/secrets/workspace.json` via `GET /api/v1/workspace/secrets` — metadata only. */
  secrets: ['workspace', 'secrets'] as const,
  /** `~/.cezar/ui-state.json` via `GET/PUT /api/workspace/ui-state` (step 2.7) — cross-project
   *  GUI prefs, e.g. the sidebar's per-project collapse map (step 3.3), and — since step 3.5 —
   *  appearance + notifications, which describe the user rather than a repo. */
  uiState: ['workspace', 'ui-state'] as const,
  /** `~/.cezar/config.json`'s workspace settings slice, including instance branding. */
  config: ['workspace', 'config'] as const,
  /** Live host totals (spec `.ai/specs/2026-09-20-host-resource-telemetry.md`). One cache for
   *  both transports: local cockpits fold pushed `host` frames into it, remote ones refetch it
   *  on mount and on the visibility/reconnect reconcile. Workspace-led because the machine is
   *  the machine, whichever project is on screen. */
  hostUsage: ['workspace', 'host-usage'] as const,
  /** Agent accounts via `GET /api/v1/workspace/agent-profiles` (spec 2026-07-29-agent-profiles).
   *  Workspace-led like the registry: an account describes the machine, not a repo. */
  agentProfiles: ['workspace', 'agent-profiles'] as const,
  agentFallbackPolicy: (projectId: string) => ['workspace', 'agent-profiles', 'fallback-policy', projectId] as const,
  /** One account's identity, keyed by its route id. A child of `agentProfiles` so removing an
   *  account drops any details cached for it in the same invalidation. */
  agentAccountDetails: (routeId: string) =>
    ['workspace', 'agent-profiles', 'details', routeId] as const,
  /** One account's auth state — a child of `agentProfiles`, so removing an account drops it too. */
  agentAccountStatus: (routeId: string) =>
    ['workspace', 'agent-profiles', 'status', routeId] as const,
  /** The newest inline login session per account (spec 2026-11-18-inline-account-reconnect), fed
   *  by the start route and the `agent-login` SSE event. Never carries a pasted code or key. */
  agentLogin: (provider: string, profileId: string) => ['workspace', 'agent-login', provider, profileId] as const,
  /** The last `account-reconnected` news per account: what the card and quiet lines say after. */
  accountReconnected: (provider: string, profileId: string) => ['workspace', 'account-reconnected', provider, profileId] as const,
  skillsUpdateAll: ['workspace', 'skills-update'] as const,
  skillsUpdate: (projectId: string) => ['workspace', 'skills-update', projectId] as const,
  /** cezar's own updater via `GET /api/v1/workspace/self-update` (self-update PoC). */
  selfUpdate: ['workspace', 'self-update'] as const,
  selfUpdateDevelopment: ['workspace', 'self-update', 'development'] as const,
  /** cezar's own GitHub star count via `GET /api/v1/star-count`, behind the sidebar's ⭐ ask.
   *  Workspace-led: the number is about cezar, not about whichever project is on screen. */
  starCount: ['workspace', 'star-count'] as const,
  /** The opt-in telemetry answer via `GET /api/v1/telemetry/consent` — one per machine. */
  telemetryConsent: ['workspace', 'telemetry-consent'] as const,
  /** One directory listing from `GET /api/fs/browse` (step 4.2's folder picker). Keyed by the
   *  browsed path — `null` is the browse root, whose absolute location only the server knows.
   *  Not scope-led: there is one filesystem behind the workspace, not one per project. */
  fsBrowseRoot: ['workspace', 'fs-browse'] as const,
  fsBrowse: (path: string | null, showHidden = false) =>
    [...workspaceQueryKeys.fsBrowseRoot, path, showHidden] as const,
}
