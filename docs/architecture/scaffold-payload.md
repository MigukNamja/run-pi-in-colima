# The scaffold payload — the container-side files the images bake

The navigator's index into the **scaffold payload**: the tracked files under `.sandcastle/.pi/` (pi extensions and agent context) plus `.sandcastle/entrypoint.sh` — ~1,450 LOC of container-side code the interactive image bakes, none of it host-side runner source. [`domain-map.md`](domain-map.md) places these files in its scaffold-tree row; this page answers the narrower question — what does each extension hook, what surface does it add to a session, what does it touch, and how does it fail?

**The lockstep pin:** `test/scaffoldjs.test.mjs` reads this page against `git ls-files .sandcastle/.pi/extensions` in both directions — every tracked extension file must be named here, and every `.sandcastle/.pi/extensions/…` path named here must be tracked. A new extension cannot join the payload undocumented, and a deleted one cannot leave a stale row.

**One deliberate exclusion:** `.sandcastle/.pi/extensions/herdr-agent-state.ts` (396 LOC) is **not** this doc's subject. It is the in-container client half of the herdr pane service, and its contract lives in [`herdr/README.md`](../../herdr/README.md) (ADR-0029) — this page's job is to say so, not to re-describe it.

## Why this payload lives in the scaffold tree

Two delivery steps put it in a session, and two ADRs keep it here:

- **The bake.** The interactive image is rendered into `.sandcastle/Dockerfile` and built with `.sandcastle/` as build context; `bin/lib/tpl/Dockerfile.tpl` copies the payload in twice: `.pi/extensions/` → `/home/agent/.pi/agent/extensions/` and `.pi/agent/` → `/home/agent/.pi/agent/`. `.sandcastle/entrypoint.sh` goes to `/usr/local/bin/sandcastle-entrypoint.sh` in **both** images — the AFK image copies the entrypoint and nothing else from this payload (pruned stock posture, ADR-0003: no extensions, no tailscale, no context files).
- **The re-sync.** At every interactive container start the TUI runner's `onSandboxReady` hook (`tui-run/src/tui.mts.tpl`) replaces the container's `/home/agent/.pi/agent/extensions` wholesale with the workspace-mounted `.sandcastle/.pi/extensions` (when present), copies `.sandcastle/.pi/agent/*.md` and `settings.json` over, and writes `.sandcastle/sandbox-id`. The workspace copy always wins over the baked one: editing a tracked extension takes effect on the next launch with zero rebuilds.
- **The location rulings.** ADR-0030 excluded `.sandcastle/.pi/extensions/*.ts` from `tui-run/` and ADR-0029 excluded the herdr fork from `herdr/src/` for the same reason: these are container-side payload, not host-side runner source, so the service-folder pattern (ADR-0024/0028) does not apply — a service folder owns a service's host-side sources, suites and seam contract, and no payload file is that. The one payload file with a service contract (`herdr-agent-state.ts`) keeps its repo-owned scaffold location, provisioned into other repos copy-only-when-absent (the #374 class), with its contract in the folder that owns the service.
- **Not an image input either.** ADR-0026 reserves `bin/lib/tpl/` for the committed render sources. The extensions and agent context carry no placeholders — they are authored in place, exactly the bytes that ship. The one rendered member is `entrypoint.sh`: authored as `bin/lib/tpl/entrypoint.sh.tpl` (an image input proper), rendered into `.sandcastle/entrypoint.sh` by the interactive slice, tracked there as the pinned artifact the Dockerfiles consume.

Provisioning's piecewise carriers all live in `bin/lib/interactiveslice.sh`: `provision_herdr_fork` (herdr-agent-state.ts — refuses a stock copy, warns on drift), `provision_skill_tool` (skill-tool.ts), and `provision_repo_extensions` (`prompt-history.ts` + `subagent/`) copy **only when absent**, so a provisioned repo's tracked copy is never overwritten. `copy-code.ts` is in no provision list — it ships only in this installer repo's payload; provisioned repos simply lack `/copycode`.

The rest of the baked payload is context, not code: `.sandcastle/.pi/agent/` holds `settings.json` (pi settings: markdown config and the npm packages pi loads — pre-installed at build from `NPM_EXTENSIONS` in `bin/init-repo.sh`, the same seven `settings.json` lists) plus `AGENTS.md`/`APPEND_SYSTEM.md`, staged from the host's `~/.pi/agent` at provision. No `agents/` directory ever joins them: the subagent registry is mounted, not baked or scaffolded (ADR-0009).

## `.sandcastle/.pi/extensions/subagent/` — the subagent tool (split #408)

**What it hooks:** `.sandcastle/.pi/extensions/subagent/index.ts` registers the `subagent` tool on pi's `ExtensionAPI`; it is a 20-line entry whose only work is handing `.sandcastle/.pi/extensions/subagent/tool.ts`'s definition to `registerTool`. Loads with every interactive session — auto-discovered in `/home/agent/.pi/agent/extensions/` (baked, then re-synced per launch). The AFK image never loads it (no extensions, ADR-0003).

The split into single-purpose modules (#408) moved no contract: the tool surface, lifecycle, caps and failure modes below are the same bytes-level promises. The module map at the end of this section names the file family that carries them; read order is `.sandcastle/.pi/extensions/subagent/execute.ts` (mode dispatch) → the mode runner for the shape you care about → the gate it uses.

**Tool surface — one tool, three invocation shapes, exactly one per call** (two or zero shapes is a refusal naming the available agents):

- **single:** `{ agent, task, cwd? }` — one agent, one task.
- **parallel:** `{ tasks: [{ agent, task, cwd? }, …] }` — up to 8 tasks, 4 subprocesses at a time; failures do not cancel siblings.
- **chain:** `{ chain: [{ agent, task, cwd? }, …] }` — sequential; a task may embed `{previous}`, replaced (all occurrences) by the prior step's final assistant output.
- Shared params: `agentScope` (`user` default, `project`, `both`), `confirmProjectAgents` (default true), `cwd` (single mode).

**Lifecycle (discovery → spawn → JSON capture → result):**

1. **Discovery** — `discoverAgents(ctx.cwd, agentScope)` (below) resolves the registry and its scope; an unknown agent name fails with the available list before any spawn.
2. **Project-scope gate** — `agentScope: project|both` with `confirmProjectAgents` (default), a UI present, and the project not trusted → a confirm dialog naming the requested project agents and their directory; declined → a canceled result. Repo-controlled agent definitions execute only on trust.
3. **Spawn** — one `pi --mode json -p --no-session` process per task, plus `--model` / `--thinking` / `--tools` / `--append-system-prompt <tmpfile>` as configured. The invocation re-execs the running pi entry (`process.execPath` + `process.argv[1]`) when resolvable, falling back to `pi` on PATH.
4. **JSON capture** — stdout is parsed line-by-line: `message_end` events append messages and accumulate per-turn usage (input/output/cacheRead/cacheWrite/cost/contextTokens, model, `stopReason`, `errorMessage`); `tool_result_end` appends tool results. Progress streams to the parent TUI as partial updates ("Parallel: N/M done…").
5. **Result** — the tool's text payload is the final assistant text (single), the last step's (chain), or per-task `### [agent] completed|failed` sections (parallel, capped per task — below). Full transcripts ride `details` for the TUI renderer; they never enter the parent model's context.

**Caps:** `MAX_PARALLEL_TASKS` 8 (a larger `tasks` array is refused before any spawn), `MAX_CONCURRENCY` 4 concurrent subprocesses, `PER_TASK_OUTPUT_CAP` 50 KiB per task in the parallel summary text (the full output stays in `details`), `COLLAPSED_ITEM_COUNT` 10 displayed items before the TUI collapses (display only).

**The isolation property (why the spawn):** each invocation is a separate `pi` process with its own context window, and `--no-session` keeps the parent's session store untouched. The parent's context receives only the captured final text; nothing the subagent reads or does back-props into the driving session except what the tool result carries. Abort: the parent's abort signal SIGTERMs the subprocess, escalating to SIGKILL after 5 s, and the aborted call propagates as a failure.

**Configuration (per agent, see discovery below):** `tools` restricts the subprocess's tool set (`--tools`); `model` pins the subprocess model — unset, it inherits the dispatching session's model and thinking level; the frontmatter body becomes the system prompt, passed as a 0600 temp file (`os.tmpdir()/pi-subagent-*/prompt-<name>.md`, deleted in a `finally`).

**Touches:** processes — one spawned `pi` per task; files — the registry's `.md` files (read-only) and the temp prompt file; network — each subprocess reaches the model vendor through the run's egress exactly as the parent does (in the sandbox, the per-run llmproxy sidecar); it writes no session, log or state files of its own.

**Failure modes:** single — a failed subprocess (non-zero exit, or `stopReason` `error`/`aborted`) is an `isError` result naming the agent and the error text; chain — the first failing step stops the chain with `isError` ("Chain stopped at step N"); parallel — the summary reports `successCount/total succeeded`; spawn errors resolve to exit 1; aborts propagate. Discovery itself never throws (see below).

**Module map — one responsibility per file, grouped by the contract they jointly carry:**

| Modules | Contract |
|---|---|
| `.sandcastle/.pi/extensions/subagent/index.ts`, `.sandcastle/.pi/extensions/subagent/tool.ts` | the registration surface: tool name `subagent`, its label, the description text, `parameters`, and the four handlers' wiring. Nothing else lives here. |
| `.sandcastle/.pi/extensions/subagent/schemas.ts`, `.sandcastle/.pi/extensions/subagent/types.ts` | the parameter schema (`SubagentParams`) and the shared types (`SingleResult`, `SubagentDetails`, `UsageStats`, `RunEnv`). |
| `.sandcastle/.pi/extensions/subagent/execute.ts` | mode resolution (exactly one of single/parallel/chain), dispatch defaults from the session's model and thinking level, and the per-mode hand-off. |
| `.sandcastle/.pi/extensions/subagent/gate.ts` | the project-scope trust gate (step 2 of the lifecycle): who is requested, whether a dialog is owed, the cancel text. |
| `.sandcastle/.pi/extensions/subagent/single.ts`, `.sandcastle/.pi/extensions/subagent/chain.ts`, `.sandcastle/.pi/extensions/subagent/parallel.ts` | the three invocation shapes: result text, error text, progress updates, the chain's `{previous}` substitution and first-failure stop, the parallel caps and per-task summaries. |
| `.sandcastle/.pi/extensions/subagent/runner.ts`, `.sandcastle/.pi/extensions/subagent/temp-prompt.ts`, `.sandcastle/.pi/extensions/subagent/concurrency.ts` | one task's lifecycle (agent lookup, argv assembly, usage accumulation, abort propagation, cleanup), the 0600 temp system-prompt file, and the bounded worker pool the parallel mode runs on. |
| `.sandcastle/.pi/extensions/subagent/spawn.ts` | the process seam: `getPiInvocation`, the child spawn, and the line-by-line JSON event reader. |
| `.sandcastle/.pi/extensions/subagent/output.ts`, `.sandcastle/.pi/extensions/subagent/format.ts`, `.sandcastle/.pi/extensions/subagent/format-tool-call.ts` | the pure text transforms: final/error output selection, the per-task cap, display items, usage aggregation, the token/usage formatters, and the per-tool call-line formatters (a dispatched table, one small formatter per tool). |
| `.sandcastle/.pi/extensions/subagent/render-call.ts`, `.sandcastle/.pi/extensions/subagent/render-result.ts`, `.sandcastle/.pi/extensions/subagent/render-single.ts`, `.sandcastle/.pi/extensions/subagent/render-chain.ts`, `.sandcastle/.pi/extensions/subagent/render-parallel.ts`, `.sandcastle/.pi/extensions/subagent/render-shared.ts` | the TUI renderers: the call preview, the result dispatch, and one renderer per mode over the shared display-item and tool-call helpers. Display only — no result semantics. |
| `.sandcastle/.pi/extensions/subagent/details.ts`, `.sandcastle/.pi/extensions/subagent/limits.ts` | the `details` factory (mode + scope + project agents dir + results) and the four named caps. |

**Owning suite:** `test/subagenttool.test.mjs` — the pure surface (token/usage formatting, display items, result classification, the 50 KiB cap, the mode refusal, the trust gate, all three renderers against a stub theme) plus a registration test proving the package still exposes one `subagent` tool. The suite loads the modules through a stub of the pi packages, so it runs where the real runtime is not installed.

## `.sandcastle/.pi/extensions/subagent/agents.ts` — agent discovery (150 LOC)

**What it hooks:** nothing by itself — the mode dispatch in `.sandcastle/.pi/extensions/subagent/execute.ts` imports it.

**Surface:** `discoverAgents(cwd, scope)` — user scope reads `~/.pi/agent/agents` (in the sandbox, the host registry bind-mounted read-only: ADR-0009 — mounted, never baked, never scaffolded); project scope walks up from `cwd` to the nearest ancestor containing `.pi/agents/`. `both` merges the two, project entries winning same-name collisions. `formatAgentList` renders the capped "name (source): description" list the refusals quote.

**Frontmatter contract:** a registry file is Markdown — required string `name` and `description`, optional `tools` (a comma string or a YAML array; both spellings accepted), optional `model`; the body below the frontmatter is the agent's system prompt. A file missing the required strings is skipped.

**Failure modes — deliberately non-fatal:** a missing or unreadable directory, or an unreadable file, yield fewer agents, never an error; a malformed `tools` value yields no tools rather than a throw. One bad file must not take down the other agents in the same registry. The registry mount and the launcher's absent-registry warning are pinned by `tui-run/test/agentsregistry.test.mjs`.

**Owning suite:** `test/subagentagents.test.mjs` — discovery scopes and the walk-up, the frontmatter contract, the skip rules, the non-fatal paths, the collision precedence, and `formatAgentList`. It loads a byte-for-byte copy of this module through a stub of the pi package, so it judges the shipped source, not a vendored twin.

## `.sandcastle/.pi/extensions/skill-tool.ts` — the skill shim (123 LOC)

**What it hooks:** registers the `skill` tool plus a prompt snippet/guideline advertising it. The shim exists because skills ported from harnesses that do have a Skill tool say "Call the Skill tool with X" — pi has none, and those calls dead-ended into read fallbacks (#185).

**Tool surface:** `skill { name }` returns the contents of `<skills-root>/<name>/SKILL.md`, naming the loaded path so the skill's relative references stay resolvable. Search order: `<cwd>/.agents/skills/` (project overrides global), then `~/.agents/skills/`. Names must match `^[a-z0-9][a-z0-9._-]*$` after trim + lowercase.

**Touches:** reads skill files only; no writes, no network.

**Failure modes:** a symlinked skill resolving outside its root is refused; unknown or invalid names are `isError` results listing the available skills; a registration failure logs and continues — never crashes the session. Repo-owned, provisioned by `provision_skill_tool`; pinned by `test/skilltool.test.mjs`.

## `.sandcastle/.pi/extensions/copy-code.ts` — the copy-code fork (134 LOC)

**What it hooks:** registers the slash command `/copycode [n]`, the `alt+c` shortcut, and two session hooks (`session_start`, `input`) that keep a selection-copy snapshot installed (no tool surface). Load-time guard: if pi's `copyToClipboard` export has moved or been renamed, the extension throws at load — dead-on-arrival is loud, not silent.

**Command surface:** `/copycode [n]` copies the n-th newest fenced code block from the session's assistant messages, verbatim — source text, no fences, no indent, no wrap; n defaults to 1. `alt+c` is the same copy for the newest block, on a key a terminal can deliver (xterm, kitty and ghostty bind `ctrl+shift+c` to their own copy, so it never reaches the app).

**The selection snapshot (ADR-0036):** the session hooks install `globalThis.__sandcastleClipboardSnapshot`, which the image's patched TUI renderer calls on a drag-selection before it reaches the clipboard. It strips the fence rows at the selection's edges, then matches the remaining rows against the fenced source whitespace-insensitively — so a wrapped long line comes back as its one source line — and returns the matched source span, or `undefined` (selection untouched) when nothing matches — or when two blocks answer the same squashed selection with different source, since a wrong copy is worse than the rendered rows. The renderer treats the global as optional; with this extension absent, drag-copy behaves as it did before the patch. Fences: three or more backticks or tildes, closed by a fence of the same character at least as long; empty blocks ignored. Clipboard delivery rides OSC52 into the host terminal (`PI_CLIPBOARD_OSC52=1`, exported by the entrypoint).

**Failure modes:** invalid `n` → a usage warning; no block, or n beyond the block count → a warning naming how many blocks exist; a clipboard write failure → an error notify. This file is in no provisioning list — it ships only in this repo's payload. Pinned by `test/copycode.test.mjs`.

## `.sandcastle/.pi/extensions/prompt-history.ts` — the prompt-history fork (68 LOC)

**What it hooks:** two pi events — `input` (persist) and `session_start` (inject). Repo-owned per #374: `provision_repo_extensions` copies it only-when-absent, because a host mirror would overwrite repo edits on every provisioning run.

**Surface:** no tool, no command. Every real prompt — non-empty, not extension-injected, not a slash command — is saved to `~/.pi/agent/prompt-history.json`, newest first, capped at 5, duplicates moved to the front. On the next TUI session start the saved prompts are injected into the editor's history: ↑ cycles them in a brand-new session, ↓ returns to the draft.

**Touches / failure modes:** one JSON file in the container home — per-container state, not host state (a fresh container starts with empty history). A missing or corrupt file reads as empty; writes are best-effort and never throw.

## `.sandcastle/entrypoint.sh` — the container entrypoint (82 LOC, rendered)

**What it is:** the `ENTRYPOINT` of both images (interactive CMD: the stop-path holder, ADR-0013; AFK CMD: `sleep infinity`). Rendered from `bin/lib/tpl/entrypoint.sh.tpl` by the interactive slice's `render_entrypoint` with `seam_entrypoint_render_values` — the sandbox home, the workspace mount point, the config stage and the pi-config tail, declared once in `bin/lib/seamcontract.sh` (ADR-0025). The rendered artifact is what the Dockerfiles copy; the template is the tracked source.

**What it does before `exec "$@"`:**

1. **Config staging copy** (ADR-0007): `models.json` from the read-only stage → `~/.pi/agent/models.json`, chmod 444 (pi core never writes it); `advisor.json` → writable but ephemeral (changes die with the container). Both steps conditional on presence: missing advisor config → defaults; missing models config fails later, at the launcher pre-check and the runner's guard.
2. **First-boot tmux.conf** — tmux present and no `~/.tmux.conf` → write the sandbox defaults (csi-u extended keys, mouse off, escape-time 0, focus events, status off, window-size largest, RGB/extkeys/utf8 features, set-titles, set-clipboard) (#234/#240/#241/#243).
3. **`PI_CLIPBOARD_OSC52=1`** — the OSC52 clipboard pipe `/copycode` and the TUI ride.
4. **Tailscale userspace bring-up** — only when `TAILSCALE_AUTHKEY` is set and `tailscaled` exists (skipped in the AFK image: no binaries, and the key is excluded from the AFK env). A placeholder key writes a degraded status naming the host-side remedy; otherwise `ts-trial start` plus up to five `tailscale up --authkey … --hostname pi-tui-<label>-<hostname> --accept-dns=false --ssh` attempts. Every outcome lands in `.sandcastle/logs/tailscale-status` (`pending` / `ok` / `degraded: …`). Backgrounded and `|| true` — a tailnet failure never blocks the session.
5. **`exec "$@"`** — the wrapper never inspects or wraps the command.

**The naming twin:** `ts_name_label()` is the POSIX-sh copy of `bin/lib/tsname.sh` — the sanitize-don't-refuse tailnet-label rule's baked enforcement floor, held drift-free by the differential matrix in `test/tsname.test.mjs`.

**Failure modes:** every step is conditional or best-effort; the only unconditional work is the mkdir and the config copies, which tolerate absence. Degradations (placeholder key, failed `ts-trial`, failed `up`) write the status file and let the session run without a tailnet.

## Pointers instead of copies

- **The herdr fork** — `.sandcastle/.pi/extensions/herdr-agent-state.ts`: its contract, invariants and transport-only diff vs the official extension are owned by [`herdr/README.md`](../../herdr/README.md) (ADR-0029). Not restated here.
- **The patch payload** — `.sandcastle/pipatch.mjs` (rendered from `tui-run/src/pipatch.mjs`): the image build's fail-closed edit of the installed pi renderer, one `RUN` step in `Dockerfile.tpl`; its contract is in [`tui-run/README.md`](../../tui-run/README.md) and ADR-0036. Not an extension, not a runner.
- **The runners** — `.sandcastle/main.mts` (headless) and `.sandcastle/tui.mts` (interactive, rendered from `tui-run/src/tui.mts.tpl`): the AFK runner's contract is [`afk-run/README.md`](../../afk-run/README.md), the TUI runner's [`tui-run/README.md`](../../tui-run/README.md) (ADR-0027/0030/0031).
- **The seam values** — every path-level literal the entrypoint bakes declares once in `bin/lib/seamcontract.sh` (ADR-0025; design record `docs/specs/container-seam-contract.md`); this page names the tokens, never the values.
- **The pi-work wrapper and the stop-path holder** — printf-baked in `bin/lib/tpl/Dockerfile.tpl` itself, not payload files; the holder's contract is ADR-0013 and the GLOSSARY.

## Index

- **ADRs**: 0003 (the AFK image prunes the payload to the entrypoint), 0007 (config staging — the entrypoint's copy step), 0009 (the agent registry is mounted, not baked — why `.pi/agent/` has no `agents/`), 0024/0026/0028 (the folder rulings — why the payload is no folder), 0025 (the seam contract), 0029/0030 (the exclusions that keep the payload here).
- **Map**: `docs/architecture/domain-map.md` — the scaffold-tree row (where these files run) and seam 1 (the interactive boundary the payload rides).
- **Provisioners**: `bin/lib/interactiveslice.sh` — `provision_herdr_fork`, `provision_skill_tool`, `provision_repo_extensions`, the loose-extension staging and symlink refusal, `render_entrypoint`.
- **Consumers**: `bin/lib/tpl/Dockerfile.tpl` and `bin/lib/tpl/Dockerfile.afk.tpl` (the COPY steps), `tui-run/src/tui.mts.tpl` (the start-hook re-sync).
- **Tests**: `test/scaffoldjs.test.mjs` (this page's lockstep pin, plus the payload's `node --check` render surface), `test/interactivebuild.test.mjs` (the in-image extension probe), `tui-run/test/agentsregistry.test.mjs` (the registry mount and warning), `test/skilltool.test.mjs`, `test/copycode.test.mjs`, `test/tsname.test.mjs` (the entrypoint's naming twin).
- **Excluded on purpose**: `.sandcastle/.pi/extensions/herdr-agent-state.ts` → [`herdr/README.md`](../../herdr/README.md).
