import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLinkIcon, IdCardIcon } from 'lucide-react'
import { Fragment, useState } from 'react'
import { useSearchParams } from 'react-router'

import { ApiError, putWorkspaceConfig } from '@/api/client'

import {
  useAgentAccountDetails,
  useAgentProfiles,
  useHealth,
  useAgentAccountStatus,
  useConnectAgentAccount,
  useRecheckAgentAccount,
  useOpenAgentAccountFile,
  useOpenTargets,
  useProviderStatus,
  useRemoveAgentProfile,
  useRunnerModelCatalogs,
  useSelectAgentProfile,
  useUpdateAgentProfile,
  useWorkspaceConfig,
  workspaceQueryKeys,
} from '@/api/queries'
import {
  agentAccountRouteId,
  type AgentProfile,
  type AgentProfilesResponse,
  type BackendCheck,
  type ProviderId,
  type Runner,
  type SetWorkspaceConfigInput,
} from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StatusDot, type StatusDotTone } from '@/components/status-dot'
import { RUNNER_ORDER } from '@/lib/provider-status'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toaster'
import { OpenInMenu, cliTargetRunner } from '@/components/open-in-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { DefaultAgentPicker, agentPickerRows } from '@/components/default-agent-picker'
import { modelCatalogStatus, modelsForRunner, RUNNERS } from '@/routes/new-task-form'
import { AddAccountDialog } from './add-account-dialog'

/**
 * Global settings → Agent accounts (spec `.ai/specs/2026-07-29-agent-profiles.md`).
 *
 * One tab per agent, because the questions a reader has are per agent — is it installed, which
 * version, am I signed in, which folder, and which logins do I have. Stacking every agent on one
 * scroll made the answer to "what's up with Codex" something you had to hunt for.
 *
 * Global, for the same reason Projects and Resources are: a config dir describes the person and
 * the machine, never a repo.
 *
 * ## Identity is opt-in, and "hidden" means absent
 *
 * "Show details" reveals the email, organization and plan an account is signed in as. That is a
 * deliberate, narrow exception to the boundary `provider-auth.ts` keeps — "credentials, account
 * identity, and raw CLI output never cross this boundary" — so it is built to stay narrow: the data
 * is NOT a field on the accounts listing, it comes from its own on-demand route
 * (`useAgentAccountDetails`, `enabled` only once the row is expanded), and it is refused in hosted
 * mode unless remote account management is explicitly enabled. Nothing fetches it until a person
 * asks, which is what makes "hidden by default" mean the data is absent from the page rather than
 * merely unrendered.
 *
 * Rename and Remove live in that same panel rather than on the collapsed row. A row is a reading
 * surface — which account, where, signed in or not — and Remove sitting on it put a destructive
 * action one stray click from a list you scan. Behind "Show details" it is one deliberate click,
 * beside the folder and identity it actually applies to.
 *
 * ## Three decisions worth reading
 *
 * 1. **The discovered account is listed but not editable.** It is what `agentHomePaths()` finds —
 *    which honours the vendors' own env vars — so it is a fact, not a setting.
 * 2. **A folder that does not exist yet is not an error.** The documented flow is *add the account
 *    → Connect → the CLI creates the folder*. What must NOT happen is falling back to another
 *    account at run time, and that refusal lives server-side.
 * 3. **Remove only ever DEREGISTERS.** No directory is touched, no session deleted. The confirm
 *    says so out loud, because "Remove" next to a path reads as "delete my folder".
 */

const PROVIDER_LABEL: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  junie: 'Junie',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  pi: 'pi',
  copilot: 'GitHub Copilot CLI',
  omp: 'OMP',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  kimi: 'Kimi Code',
}

/** The vendor's own install/login instruction, shown when the CLI is not on this machine. */
const PROVIDER_INSTALL: Record<ProviderId, string> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm i -g @openai/codex',
  junie: 'https://www.jetbrains.com/junie/',
  opencode: 'https://opencode.ai',
  cursor: 'curl https://cursor.com/install -fsS | bash',
  pi: 'https://github.com/badlogic/pi-mono',
  copilot: 'npm i -g @github/copilot',
  omp: 'brew install can1357/tap/omp',
  antigravity: 'https://antigravity.google/docs/cli/',
  gemini: 'npm i -g @google/gemini-cli',
  kimi: 'https://moonshotai.github.io/kimi-code/',
}

/** Same vocabulary the Providers card uses — one wording for "is this logged in?". */
const STATUS_PRESENTATION = {
  connected: { label: 'Connected', tone: 'success' },
  disconnected: { label: 'Not connected', tone: 'pending' },
  'not-installed': { label: 'Not installed', tone: 'neutral' },
  unknown: { label: 'Could not verify', tone: 'danger' },
} as const satisfies Record<string, { label: string; tone: StatusDotTone }>

export function AccountsSection() {
  const profiles = useAgentProfiles()

  if (profiles.isPending) {
    return (
      <p data-slot="accounts-loading" className="p-4 text-ui text-soft-foreground md:p-6">
        Loading agent accounts…
      </p>
    )
  }
  if (profiles.isError) {
    return (
      <CenteredState
        icon={<IdCardIcon />}
        tone="danger"
        title="Agent accounts did not load"
        subtitle={profiles.error.message}
        heading="h2"
      />
    )
  }
  return <AccountsPane data={profiles.data} />
}

function AccountsPane({ data }: { data: AgentProfilesResponse }) {
  const health = useHealth()
  const [adding, setAdding] = useState<ProviderId | null>(null)
  const [confirming, setConfirming] = useState<AgentProfile | null>(null)
  const remove = useRemoveAgentProfile()

  const providers: readonly ProviderId[] = RUNNER_ORDER
  const [searchParams] = useSearchParams()
  const requested = searchParams.get('agent')
  const initialTab = providers.find((provider) => provider === requested) ?? 'claude'

  if (!data.editable) {
    return (
      <div
        data-slot="accounts-section"
        className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4 md:p-6"
      >
        <h2 className="text-sm font-semibold text-foreground">Agent accounts</h2>
        <p data-slot="accounts-hosted" className="text-ui text-soft-foreground">
          Agent accounts are disabled for remote access. On a trusted, authenticated self-hosted
          deployment, set CEZ_REMOTE_AGENT_ACCOUNTS=1 and restart cezar.
        </p>
      </div>
    )
  }

  return (
    <div
      data-slot="accounts-section"
      className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-4 pb-[calc(90px+env(safe-area-inset-bottom))] md:p-6 md:pb-6"
    >
      <div>
        <h2 className="text-sm font-semibold text-foreground">Agent accounts</h2>
        <p className="text-ui text-muted-foreground">
          One agent per tab: whether it is installed, and which logins you have. Add a second
          config folder to keep a work account beside a personal one; each project picks which it
          uses in its own Agents settings.
        </p>
      </div>

      <DefaultsForNewProjects profiles={data} />

      {}
      <Tabs key={initialTab} defaultValue={initialTab}>
        <TabsList variant="line" data-slot="accounts-tabs">
          {providers.map((provider) => (
            <TabsTrigger key={provider} value={provider} data-provider={provider}>
              {PROVIDER_LABEL[provider]}
            </TabsTrigger>
          ))}
        </TabsList>

        {providers.map((provider) => (
          <TabsContent key={provider} value={provider} className="pt-4">
            <AgentTab
              provider={provider}
              check={health.data?.checks?.find((c) => c.name === provider)}
              accounts={data.profiles.filter((p) => p.provider === provider)}
              canCarryAccounts={data.profileCapableProviders.includes(provider)}
              onAdd={() => setAdding(provider)}
              onRemove={setConfirming}
            />
          </TabsContent>
        ))}
      </Tabs>

      {}
      {adding !== null ? (
        <AddAccountDialog
          key={adding}
          open
          onOpenChange={(open) => !open && setAdding(null)}
          providers={data.profileCapableProviders}
          initialProvider={adding}
        />
      ) : null}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent data-slot="accounts-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{confirming?.label}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This only forgets the account. Nothing in {confirming?.configDir} is deleted — not
              your login, not your sessions. Projects using it fall back to the default account,
              and tasks that ran under it can no longer be resumed from here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-action="accounts-remove-confirm"
              disabled={remove.isPending}
              onClick={() => {
                const target = confirming
                if (!target) return
                remove.mutate(target.id, {
                  onSuccess: () => {
                    setConfirming(null)
                    toast(`Removed ${target.label}`)
                  },
                  onError: (error) => toast(error.message, { tone: 'danger' }),
                })
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** One agent: what the machine has, then the logins configured for it. */
function AgentTab({
  provider,
  check,
  accounts,
  canCarryAccounts,
  onAdd,
  onRemove,
}: {
  provider: ProviderId
  /** The `/api/v1/health` probe for this CLI — the ONE place a version can honestly come from. */
  check: BackendCheck | undefined
  accounts: AgentProfile[]
  canCarryAccounts: boolean
  onAdd: () => void
  onRemove: (account: AgentProfile) => void
}) {
  const installed = check?.available === true

  return (
    <div data-slot="accounts-provider" data-provider={provider} className="flex flex-col gap-4">
      {}
      <dl className="divide-y divide-border/60 overflow-hidden rounded-md border border-border bg-card text-ui">
        <Row label="Installed">
          {check === undefined ? (
            <span className="text-muted-foreground">Checking…</span>
          ) : installed ? (
            <span data-slot="agent-installed">Yes</span>
          ) : (
            <span data-slot="agent-installed" className="text-muted-foreground">
              No — <code className="text-label">{PROVIDER_INSTALL[provider]}</code>
            </span>
          )}
        </Row>
        {installed && check?.version ? (
          <Row label="Version">
            <span data-slot="agent-version" className="font-mono text-label">
              {check.version}
            </span>
          </Row>
        ) : null}
        <Row label="Accounts">
          <span>
            {accounts.length === 1
              ? 'the discovered one'
              : `${accounts.length} (1 discovered, ${accounts.length - 1} added)`}
          </span>
        </Row>
      </dl>

      <div className="flex items-center justify-between gap-3">
        <h3 className="text-ui font-semibold text-foreground">Logins</h3>
        {canCarryAccounts ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-action="accounts-add"
            data-provider={provider}
            onClick={onAdd}
          >
            Add account
          </Button>
        ) : null}
      </div>

      <ul className="divide-y divide-border/60 rounded-md border border-border bg-card">
        {accounts.map((account) => (
          <AccountRow key={account.id} account={account} onRemove={() => onRemove(account)} />
        ))}
      </ul>

      {!canCarryAccounts ? (
        <p data-slot="accounts-single-only" className="text-meta text-soft-foreground">
          {PROVIDER_LABEL[provider]} can only hold one account here: it keeps its credentials
          outside its config folder, so a second folder would change settings without changing the
          login — which would say “work account” while billing the other one.
        </p>
      ) : null}
    </div>
  )
}


/**
 * What a project that has chosen nothing runs (spec 2026-07-29-agent-profiles).
 *
 * Lives on THIS page rather than one of its own: it is the same subject — the logins on this
 * machine — and a second page would mean setting up an account here and then going elsewhere to say
 * "use it". Above the tabs because it is a cross-agent answer; splitting it into the per-agent tabs
 * would mean visiting all three to read one fact.
 *
 * DEFAULTS, never overrides. A project's own `.ai/cezar/config.json` still wins key by key, and a
 * project that has already picked an account keeps it — so changing these can never quietly
 * re-point work someone already configured onto another subscription. The copy says so, because
 * "default" alone does not distinguish the two.
 *
 * Two stores for one click, the same split the rest of the feature makes: the runner and models go
 * to `~/.cezar/config.json`, the account to `~/.cezar/agent-accounts.json`. Neither is committable —
 * that is the point of them being here rather than in a repo's settings.
 */
function DefaultsForNewProjects({ profiles }: { profiles: AgentProfilesResponse }) {
  const queryClient = useQueryClient()
  const config = useWorkspaceConfig()
  const providerStatus = useProviderStatus()
  const catalogs = useRunnerModelCatalogs()
  const select = useSelectAgentProfile()

  const save = useMutation({
    mutationFn: (patch: SetWorkspaceConfigInput) => putWorkspaceConfig(patch),
    onSuccess: (result) => queryClient.setQueryData(workspaceQueryKeys.config, result),
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })

  if (config.data === undefined) return null

  const rows = agentPickerRows(profiles.profiles)
  const runner = config.data.agentDefaults.runner ?? 'claude'
  const models = config.data.agentDefaults.models ?? {}

  return (
    <section data-slot="accounts-defaults" className="flex flex-col gap-3 rounded-lg border border-border bg-card/40 p-3.5">
      <div>
        <h3 className="text-ui font-semibold text-foreground">Defaults for new projects</h3>
        <p className="text-ui text-muted-foreground">
          What a project runs when it has not chosen for itself — set once instead of per
          repository. A project that has chosen keeps its own.
        </p>
      </div>

      <DefaultAgentPicker
        rows={rows}
        runner={runner}
        accountFor={(id) => profiles.defaults[id] ?? null}
        providerStatus={providerStatus}
        disabled={save.isPending}
        accountDisabled={select.isPending}
        onPick={(picked, account, hasAccountChoice) => {
          if (picked !== runner) save.mutate({ agentDefaults: { runner: picked } })
          if (hasAccountChoice) {
            select.mutate(
              { projectId: null, provider: picked, profileId: account },
              { onError: (error: Error) => toast(error.message, { tone: 'danger' }) },
            )
          }
        }}
      />

      <div className="flex flex-col gap-2">
        <span className="text-xs text-muted-foreground">Default model per agent</span>
        {RUNNERS.map((entry) => (
          <label key={entry.id} className="flex items-center gap-3">
            <span className="w-24 shrink-0 font-mono text-xs text-muted-foreground">{entry.label}</span>
            <select
              aria-label={`Default model for ${entry.label}`}
              data-slot="accounts-default-model"
              data-runner={entry.id}
              value={models[entry.id] ?? ''}
              disabled={save.isPending}
              onChange={(event) =>
                save.mutate({
                  agentDefaults: {
                    models: { [entry.id]: event.target.value || null } as Partial<
                      Record<Runner, string | null>
                    >,
                  },
                })
              }
              className="block w-full max-w-xs rounded-md border border-input bg-card px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
            >
              {modelsForRunner(entry.id, catalogs[entry.id].data, [models[entry.id]]).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.id === '' ? 'auto (default)' : model.label}
                </option>
              ))}
              {modelCatalogStatus(entry.id, catalogs[entry.id].data, catalogs[entry.id].isError) ? (
                <option disabled>
                  {modelCatalogStatus(entry.id, catalogs[entry.id].data, catalogs[entry.id].isError)}
                </option>
              ) : null}
            </select>
          </label>
        ))}
      </div>
    </section>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 px-3.5 py-2.5">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  )
}

function AccountRow({ account, onRemove }: { account: AgentProfile; onRemove: () => void }) {
  const [showDetails, setShowDetails] = useState(false)
  const routeId = agentAccountRouteId(account)
  const connect = useConnectAgentAccount()
  const recheck = useRecheckAgentAccount()
  const probed = useAgentAccountStatus(routeId, account.status === undefined)
  const status = account.status ?? probed.data?.status
  const presentation = status ? STATUS_PRESENTATION[status.status] : undefined

  return (
    <li
      data-slot="account-row"
      data-account={account.id}
      className="flex flex-col gap-2 px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-ui font-medium text-foreground">{account.label}</span>
            {account.isDefault ? (
              <Badge variant="ghost" className="shrink-0 text-micro text-muted-foreground">
                discovered
              </Badge>
            ) : null}
          </div>
          <p
            data-slot="account-path"
            className="mt-0.5 truncate font-mono text-meta text-soft-foreground"
            title={account.path}
          >
            {account.configDir}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {}
            <StatusDot tone={presentation?.tone ?? 'neutral'} pulse={presentation === undefined} />
            <span data-slot="account-status">{presentation?.label ?? 'Checking…'}</span>
            {!account.exists ? (
              <span data-slot="account-missing">— folder not created yet; Connect will make it</span>
            ) : !account.looksValid ? (
              <span data-slot="account-unrecognised">
                — this folder does not look like {PROVIDER_LABEL[account.provider]} config yet
              </span>
            ) : null}
          </div>
          {status?.status === 'not-installed' && status.hint ? (
            <p data-slot="account-install-hint" className="mt-1 text-xs text-soft-foreground">
              {status.hint}
            </p>
          ) : null}
        </div>

        {}
        <div className="flex shrink-0 items-center gap-2">
          {}
          {status?.status !== 'connected' && status?.status !== 'not-installed' ? (
            <Button
              type="button"
              size="sm"
              data-action="account-connect"
              disabled={connect.isPending}
              onClick={() =>
                connect.mutate(
                  { provider: account.provider, ...(account.isDefault ? {} : { profileId: account.id }) },
                  {
                    onSuccess: (result) =>
                      toast(result.opened
                        ? 'Finish signing in in the terminal, then Check again.'
                        : 'This account is already connected.'),
                    onError: (error: Error) =>
                      error instanceof ApiError && error.command
                        ? toast(`${error.message} — run: ${error.command}`, { tone: 'danger', expected: true })
                        : toast(error.message, { tone: 'danger' }),
                  },
                )
              }
            >
              Connect
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-action="account-recheck"
            disabled={recheck.isPending}
            title="Re-probe this account's login now, instead of waiting for the cached answer"
            onClick={() =>
              recheck.mutate(routeId, {
                onError: (error: Error) => toast(error.message, { tone: 'danger' }),
              })
            }
          >
            Check again
          </Button>
          {}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-action="account-details-toggle"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((on) => !on)}
          >
            {showDetails ? 'Hide details' : 'Show details'}
          </Button>
        </div>
      </div>

      {showDetails ? (
        <AccountDetails account={account} routeId={routeId} onRemove={onRemove} />
      ) : null}
    </li>
  )
}

/** The opt-in half of a row: who this login is, its own config files, and managing it. */
function AccountDetails({
  account,
  routeId,
  onRemove,
}: {
  account: AgentProfile
  routeId: string
  onRemove: () => void
}) {
  const health = useHealth()
  const details = useAgentAccountDetails(routeId, true)
  const open = useOpenAgentAccountFile()
  const targets = useOpenTargets()
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(account.label)
  const rename = useUpdateAgentProfile()
  const localHandoff = health.data ? (health.data.capabilities?.localHandoff ?? true) : false

  const detected = targets.data?.targets ?? []
  const fileChoices = detected
    .filter((t) => cliTargetRunner(t.id) === undefined && t.id !== 'terminal' && t.id !== 'finder')
    .map((target) => ({ target }))
  const folderChoices = detected
    .filter((t) => cliTargetRunner(t.id) === undefined)
    .map((target) => ({ target }))

  const openPath = (file: string, label: string, target?: string) =>
    open.mutate(
      { routeId, file, ...(target ? { target } : {}) },
      {
        onError: (error) => toast(error.message, { tone: 'danger' }),
        onSuccess: () => toast(`Opened ${label}`),
      },
    )

  return (
    <div data-slot="account-details" className="rounded-md border border-border/60 bg-muted/30 p-3">
      {details.isPending ? (
        <p className="text-xs text-muted-foreground">Reading account details…</p>
      ) : details.isError ? (
        <p data-slot="account-details-error" className="text-xs text-danger">
          {details.error.message}
        </p>
      ) : details.data.available ? (
        <dl data-slot="account-identity" className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          {details.data.fields.map((field) => (
            <Fragment key={field.label}>
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 truncate text-foreground" title={field.value}>
                {field.value}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : (
        <p data-slot="account-identity-unavailable" className="text-xs text-muted-foreground">
          {details.data.reason ?? 'No account details to show.'}
        </p>
      )}

      {localHandoff ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
          <span className="mr-1 text-xs text-muted-foreground">Config files</span>
          {account.files.map((file) => (
            <OpenInMenu
              key={file.id}
              slot="account-open-file"
              label={file.label}
              triggerVariant="outline"
              disabled={open.isPending}
              title={file.exists ? file.path : `${file.path} — not created yet`}
              choices={fileChoices}
              onPick={(target) => openPath(file.id, file.label, target)}
              leading={
                <DropdownMenuItem
                  data-target="system"
                  onSelect={() => openPath(file.id, file.label)}
                >
                  <ExternalLinkIcon aria-hidden="true" />
                  System default
                </DropdownMenuItem>
              }
            />
          ))}
          <OpenInMenu
            slot="account-open-folder"
            label="Folder"
            disabled={open.isPending}
            title={account.path}
            choices={folderChoices}
            onPick={(target) => openPath('folder', 'folder', target)}
            leading={
              <DropdownMenuItem data-target="system" onSelect={() => openPath('folder', 'folder')}>
                <ExternalLinkIcon aria-hidden="true" />
                System default
              </DropdownMenuItem>
            }
          />
        </div>
      ) : null}

      {}
      {account.isDefault ? null : (
        <div
          data-slot="account-manage"
          className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5"
        >
          <span className="mr-1 text-xs text-muted-foreground">Account</span>
          {renaming ? (
            <>
              <input
                type="text"
                autoFocus
                aria-label={`Name for ${account.label}`}
                data-slot="account-rename-input"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="w-48 rounded-md border border-input bg-card px-2 py-1 text-xs outline-none focus-visible:border-ring"
              />
              <Button
                type="button"
                size="sm"
                data-action="account-rename-save"
                disabled={rename.isPending || draft.trim() === '' || draft.trim() === account.label}
                onClick={() =>
                  rename.mutate(
                    { id: account.id, label: draft.trim() },
                    {
                      onSuccess: () => setRenaming(false),
                      onError: (error) => toast(error.message, { tone: 'danger' }),
                    },
                  )
                }
              >
                Save
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraft(account.label)
                  setRenaming(false)
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="account-rename"
                onClick={() => setRenaming(true)}
              >
                Rename
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="account-remove"
                onClick={onRemove}
              >
                Remove
              </Button>
              {}
              <span className="text-xs text-muted-foreground">
                Renaming changes what cezar calls this account, not its folder.
              </span>
            </>
          )}
        </div>
      )}
    </div>
  )
}
