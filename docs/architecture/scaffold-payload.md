# The scaffold payload — the container-side files the images bake

The navigator's index into the **scaffold payload**: the tracked files under `.sandcastle/.pi/` (pi extensions and agent context) plus `.sandcastle/entrypoint.sh` — ~3,200 LOC of container-side code the interactive image bakes, none of it host-side runner source. [`domain-map.md`](domain-map.md) places these files in its scaffold-tree row; this page answers the narrower question — what does each extension hook, what surface does it add to a session, what does it touch, and how does it fail?

**The lockstep pin:** `guards/scaffoldjs.test.mjs` reads this page against `git ls-files .sandcastle/.pi/extensions` in both directions — every tracked extension file must be named here, and every `.sandcastle/.pi/extensions/…` path named here must be tracked. A new extension cannot join the payload undocumented, and a deleted one cannot leave a stale row.

**One deliberate exclusion:** `.sandcastle/.pi/extensions/herdr-agent-state.ts` (396 LOC) is **not** this doc's subject. It is the in-container client half of the herdr pane service, and its contract lives in [`herdr/README.md`](../../herdr/README.md) — this page's job is to say so, not to re-describe it.

## Why this payload lives in the scaffold tree

Two delivery steps put it in a session, and two location rules keep it here:

- **The bake.** The interactive image is rendered into `.sandcastle/Dockerfile` and built with `.sandcastle/` as build context; `bin/lib/slice/tpl/Dockerfile.tpl` copies the payload in twice: `.pi/extensions/` → `/home/agent/.pi/agent/extensions/` and `.pi/agent/` → `/home/agent/.pi/agent/`. `.sandcastle/entrypoint.sh` goes to `/usr/local/bin/sandcastle-entrypoint.sh` in **both** images — the AFK image copies the entrypoint and nothing else from this payload (no extensions, no context files).
- **The re-sync.** At every interactive container start the TUI runner's `onSandboxReady` hook (`tui-run/src/tui.mts.tpl`) replaces the container's `/home/agent/.pi/agent/extensions` wholesale with the workspace-mounted `.sandcastle/.pi/extensions` (when present), copies `.sandcastle/.pi/agent/*.md` and `settings.json` over, and writes `.sandcastle/sandbox-id`. The workspace copy always wins over the baked one: editing a tracked extension takes effect on the next launch with zero rebuilds.
- **The location rule.** `.sandcastle/.pi/extensions/*.ts` from `tui-run/` and the herdr fork are excluded from `tui-run/` and `herdr/src/` for the same reason: these are container-side payload, not host-side runner source, so the service-folder pattern does not apply — a service folder owns a service's host-side sources, suites and seam contract, and no payload file is that. The one payload file with a service contract (`herdr-agent-state.ts`) keeps its repo-owned scaffold location, provisioned into other repos copy-only-when-absent (the #374 class), with its contract in the folder that owns the service.
- **Not an image input either.** The tree reserves `bin/lib/slice/tpl/` for the committed render sources. The extensions and agent context carry no placeholders — they are authored in place, exactly the bytes that ship. The one rendered member is `entrypoint.sh`: authored as `bin/lib/slice/tpl/entrypoint.sh.tpl` (an image input proper), rendered into `.sandcastle/entrypoint.sh` by the interactive slice, tracked there as the pinned artifact the Dockerfiles consume.

Provisioning's piecewise carriers all live in `bin/lib/slice/interactiveslicelib/provision.sh` (sourced by the `bin/lib/slice/interactiveslice.sh` entry): `provision_herdr_fork` (herdr-agent-state.ts — refuses a stock copy, warns on drift), `provision_skill_tool` (skill-tool.ts), and `provision_repo_extensions` (`prompt-history.ts`, `ask-user-question.ts`, `subagent/`, `advisor/`) copy **only when absent**, so a provisioned repo's tracked copy is never overwritten. `copy-code.ts` is in no provision list — it ships only in this installer repo's payload; provisioned repos simply lack `/copycode`.

The rest of the baked payload is context, not code: `.sandcastle/.pi/agent/` holds `settings.json` (pi settings: markdown config and the npm packages pi loads — pre-installed at build from `NPM_EXTENSIONS` in `bin/init-repo.sh`, the same four `settings.json` lists; what each costs a session is the census below) plus `AGENTS.md`/`APPEND_SYSTEM.md`, staged from the host's `~/.pi/agent` at provision. No `agents/` directory ever joins them: the subagent registry is mounted, not baked or scaffolded.

## The npm package census (#552) — what the baked packages cost a session

Every interactive sandbox session pays a standing prefix for the baked packages: the tool schemas on the wire, their `<tools>`/`<rules>` prompt lines, and any section an extension appends. The census below measures that cost on a **real emitted provider request**, not a reconstruction: two `pi --mode json` sessions (pi 1.5.2, `greenpt/glm-5.3-flash`, empty cwd, identical launch) — one with the full baked set plus the two repo-owned tools, one with built-ins only — and the provider request dumped at `before_provider_request`. Char counts are python `len()` over the request's system message and `tools` array (the OpenAI-compat wire format); token numbers are the calibrated estimate only (`chars ÷ 4.45`, the [prefill divisor](../agents/prefill.md)). Headless measurement: interactive sessions additionally carry `ask_user_question` (see its row).

**Reconciliation.** With the full baked set the standing prefix is 20,846 chars (system 4,870 + tool wire 15,976 over 15 tools); built-ins only it is 5,207 (system 2,259 + tool wire 2,948 over 4 tools). The delta — **15,639 chars ≈ 3,514 tokens per session** — closes exactly: system sections +2,611 (tools lines +667, rules lines +764, the advisor's `advisor_invocation_settings` section +1,178, join padding +2) plus tool wire +13,028. A stub harness serialising `{name, description, parameters}` per tool reads the 11 package/repo tools at 12,754 chars — the wire runs +274 (+2.1%) on `type/function` framing and schema normalisation — and the stub's snippet/guideline chars match the section deltas within per-line framing (+89). Numbers below are wire chars unless a row says stub.

| Package | Tools | Wire | Prompt lines | Sections | Total |
|---|---|---:|---:|---:|---:|
| pi-web-access | `web_search` 1,381 · `source_check` 957 · `fetch_content` 1,554 · `get_search_content` 926 | 4,818 | 353 snippets | — | 5,171 |
| repo `advisor` *(replaced pi-advisor-flow, #557)* | `ask_advisor` 817 · `record_advisor_outcome` 553 | 1,370 | 53 tools line | 325 | 1,699 |
| pi-web-fetch *(dropped #552)* | `web_fetch` 2,122 | 2,122 | — | — | 2,122 |
| repo `subagent` | `subagent` 1,901 | 1,901 | — | — | 1,901 |
| repo `skill` | `skill` 503 | 503 | 313 (133 + 180 guideline) | — | 816 |
| pi-context-tools | `context_info` 273 · `compact_context` 263 | 536 | — | — | 536 |
| repo `ask-user-question` *(replaced `@juicesharp/rpiv-ask-user-question`, #556)* | `ask_user_question` — **absent headless**: the extension's `hasUI` reconciler strips it before each turn's tool snapshot | 0 | — | — | 0 (interactive ≈ 1,420 stub ≈ 319 tokens) |
| pi-agentsmd | none — `/init` TUI command only | 0 | — | — | 0 |
| @shuhaowu/pi-tps-report | none — TUI token-rate widget only | 0 | — | — | 0 |

The rows sum to the measured delta: wire 13,028 + prompt lines 1,342 + framing ≈ 89 + advisor section 1,178 + padding = 15,639.

**Rulings (one per package, #552):**

- **pi-web-fetch — dropped.** `fetch_content` (pi-web-access) covers the job after a capability comparison, not a name comparison: pages, PDFs, GitHub repos, images and video, in `readable`/`raw`/`answer` modes with LLM answer-mode distillation and URL batching — a superset of `web_fetch`'s prompt distillation and batch. `web_fetch`'s one distinctive capability is local Chromium rendering of JS-heavy pages (which `fetch_content` refuses with an explicit error rather than returning junk); against that, `web_fetch` cost 2,122 wire chars in **every** session, ~637 MB of image (its puppeteer dependency downloads Chrome at install: 377 MB browser + 260 MB headless shell, measured), and a Python tool-runner dependency for its trafilatura extraction. Its own description defers GitHub to the `gh` CLI, which the image bakes. uv stays baked (pi's runtime tool downloader stays short-circuited); only this package's use of it goes.
- **advisor — replaced pi-advisor-flow, now repo-owned (#557).** `ask_advisor` is the repo methodology's spine (the advisor trigger), so the surface stays and the npm package leaves the image. The tracked `.sandcastle/.pi/extensions/advisor/` keeps the used features — the two tools, the `advisor_invocation_settings` section, secret redaction with the package's caps, `gitContext` none/summary/full, `followUpTo` continuation, call-time `advisor.json` reads with the fallback-model retry, and the JSONL outcome log (same path and entry shape) — and drops the unused ones (the jev classifier, scouting, herdr notifications, image support, custom renderers, the loop-gate, the gate commands, outcome stats, the `/advisor` commands, budget and countdown messages). Measured on the same session audit as the #552 numbers above (toolsAdded JSON + the stored section): 4,258 → 1,699 chars — **−2,559 ≈ −575 tokens per session, −60% of the package's standing cost** (wire accounting: ask 817 + record 553 + section 325).
- **record_advisor_outcome — the finer gate landed with the rewrite (#557).** The 527-char tool no longer ships active-while-inactive: `advisor.json` `"advisorOutcomeLogging": true` (the package's default-off preserved) enables the append; off, the tool answers "disabled" and writes nothing, and the section's `outcome logging: on|off` line reports the live state.
- **ask_user_question — kept, now repo-owned (#556).** The npm package (`@juicesharp/rpiv-ask-user-question@2.15.0`) left the image; the same tool surface is carried by the tracked `.sandcastle/.pi/extensions/ask-user-question.ts`. Still self-conditioning, measured: headless sessions strip `ask_user_question` (absent from the 15-tool request above), so AFK-style and `--mode json` runs pay 0; interactive sessions pay ≈ 1,420 stub chars (1,019 tool + 81 snippet + 320 guidelines ≈ 319 tokens) exactly where the questionnaire dialog is usable — the package's ≈ 5,084 (≈ 1,143 tokens) for the same surface.
- **subagent + skill (repo-owned) — kept.** 1,901 + 816 chars for the sandbox's parallelism mechanism and the skills-port shim; the AFK image loads neither, the interactive image uses both.
- **pi-context-tools — kept.** 536 chars for `context_info`/`compact_context`, both live in-session.
- **pi-agentsmd, @shuhaowu/pi-tps-report — kept.** 0 prompt chars each (a `/init` command and a TUI widget); they cost install weight only.

**Before/after (prefill, #552):** package cost per headless session 15,639 chars ≈ 3,514 tokens → 13,517 ≈ 3,038 after the drop (−2,122 ≈ −477 tokens, −14% of the package cost; the interactive image additionally sheds ~637 MB). Interactive sessions: ≈ 20,723 chars ≈ 4,657 tokens before → ≈ 18,601 ≈ 4,180 after. These compose with any `project_context`: the measured delta is cwd-independent (both sessions ran an empty cwd; the [prefill baseline](../agents/prefill.md) is the AFK sandbox, which bakes no packages).

**Backed by `guards/npmpackagecensus.test.mjs`**: the kept set in the fenced block below must equal `NPM_EXTENSIONS` in `bin/init-repo.sh` order-exactly, the dropped package must be absent from every list copy, and the reconciliation anchors above must survive edits.

```text
@shuhaowu/pi-tps-report
pi-agentsmd
pi-context-tools
pi-web-access
```

**Before/after (prefill, #556):** one serializer both sides (typebox-stub JSON of `{name, description, parameters}` + snippet + guidelines; the npm side reads the package's shipped `DEFAULT_TOOL_DESCRIPTION`/`DEFAULT_PROMPT_SNIPPET`/`DEFAULT_PROMPT_GUIDELINES` and its real `QuestionParamsSchema`, measured 2026-11-11 on pi 1.5.2, node 22.23.3): the tool's standing prefix drops 5,067 → 1,420 chars — **−3,647 ≈ −873 tokens per interactive session** (−72% of the tool's cost; headless sessions were already at 0 and stay at 0).

**Before/after (prefill, #557):** one serializer both sides (the session's `toolsAdded` JSON + the stored section, the same audit that produced the 4,258 before number; measured 2026-11-11 on pi 1.5.2, greenpt/glm-5.3-flash, live `pi --mode json` child session with the folder extension loaded): the advisor's standing prefix drops 4,258 → 1,699 chars — **−2,559 ≈ −575 tokens per session, −60% of the package's cost** — while keeping the advisor trigger, the redaction set and caps, the outcome log and the fallback path.

## `.sandcastle/.pi/extensions/subagent/` — the subagent tool (split #408)

**What it hooks:** `.sandcastle/.pi/extensions/subagent/index.ts` registers the `subagent` tool on pi's `ExtensionAPI`; it is a 20-line entry whose only work is handing `.sandcastle/.pi/extensions/subagent/tool.ts`'s definition to `registerTool`. Loads with every interactive session — auto-discovered in `/home/agent/.pi/agent/extensions/` (baked, then re-synced per launch). The AFK image never loads it (no extensions).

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

**Owning suite:** `payload/subagenttool.test.mjs` — the pure surface (token/usage formatting, display items, result classification, the 50 KiB cap, the mode refusal, the trust gate, all three renderers against a stub theme) plus a registration test proving the package still exposes one `subagent` tool. The suite loads the modules through a stub of the pi packages, so it runs where the real runtime is not installed.

## `.sandcastle/.pi/extensions/subagent/agents.ts` — agent discovery (150 LOC)

**What it hooks:** nothing by itself — the mode dispatch in `.sandcastle/.pi/extensions/subagent/execute.ts` imports it.

**Surface:** `discoverAgents(cwd, scope)` — user scope reads `~/.pi/agent/agents` (in the sandbox, the host registry bind-mounted read-only: mounted, never baked, never scaffolded); project scope walks up from `cwd` to the nearest ancestor containing `.pi/agents/`. `both` merges the two, project entries winning same-name collisions. `formatAgentList` renders the capped "name (source): description" list the refusals quote.

**Frontmatter contract:** a registry file is Markdown — required string `name` and `description`, optional `tools` (a comma string or a YAML array; both spellings accepted), optional `model`; the body below the frontmatter is the agent's system prompt. A file missing the required strings is skipped.

**Failure modes — deliberately non-fatal:** a missing or unreadable directory, or an unreadable file, yield fewer agents, never an error; a malformed `tools` value yields no tools rather than a throw. One bad file must not take down the other agents in the same registry. The registry mount and the launcher's absent-registry warning are pinned by `tui-run/test/agentsregistry.test.mjs`.

**Owning suite:** `payload/subagentagents.test.mjs` — discovery scopes and the walk-up, the frontmatter contract, the skip rules, the non-fatal paths, the collision precedence, and `formatAgentList`. It loads a byte-for-byte copy of this module through a stub of the pi package, so it judges the shipped source, not a vendored twin.

## `.sandcastle/.pi/extensions/skill-tool.ts` — the skill shim (123 LOC)

**What it hooks:** registers the `skill` tool plus a prompt snippet/guideline advertising it. The shim exists because skills ported from harnesses that do have a Skill tool say "Call the Skill tool with X" — pi has none, and those calls dead-ended into read fallbacks (#185).

**Tool surface:** `skill { name }` returns the contents of `<skills-root>/<name>/SKILL.md`, naming the loaded path so the skill's relative references stay resolvable. Search order: `<cwd>/.agents/skills/` (project overrides global), then `~/.agents/skills/`. Names must match `^[a-z0-9][a-z0-9._-]*$` after trim + lowercase.

**Touches:** reads skill files only; no writes, no network.

**Failure modes:** a symlinked skill resolving outside its root is refused; unknown or invalid names are `isError` results listing the available skills; a registration failure logs and continues — never crashes the session. Repo-owned, provisioned by `provision_skill_tool`; pinned by `payload/skilltool.test.mjs`.

## `.sandcastle/.pi/extensions/copy-code.ts` — the copy-code fork (134 LOC)

**What it hooks:** registers the slash command `/copycode [n]`, the `alt+c` shortcut, and two session hooks (`session_start`, `input`) that keep a selection-copy snapshot installed (no tool surface). Load-time guard: if pi's `copyToClipboard` export has moved or been renamed, the extension throws at load — dead-on-arrival is loud, not silent.

**Command surface:** `/copycode [n]` copies the n-th newest fenced code block from the session's assistant messages, verbatim — source text, no fences, no indent, no wrap; n defaults to 1. `alt+c` is the same copy for the newest block, on a key a terminal can deliver (xterm, kitty and ghostty bind `ctrl+shift+c` to their own copy, so it never reaches the app).

**The selection snapshot:** the session hooks install `globalThis.__sandcastleClipboardSnapshot`, which the image's patched TUI renderer calls on a drag-selection before it reaches the clipboard. It strips the fence rows at the selection's edges, then matches the remaining rows against the fenced source whitespace-insensitively — so a wrapped long line comes back as its one source line — and returns the matched source span, or `undefined` (selection untouched) when nothing matches — or when two blocks answer the same squashed selection with different source, since a wrong copy is worse than the rendered rows. The renderer treats the global as optional; with this extension absent, drag-copy behaves as it did before the patch. Fences: three or more backticks or tildes, closed by a fence of the same character at least as long; empty blocks ignored. Clipboard delivery rides OSC52 into the host terminal (`PI_CLIPBOARD_OSC52=1`, exported by the entrypoint).

**Failure modes:** invalid `n` → a usage warning; no block, or n beyond the block count → a warning naming how many blocks exist; a clipboard write failure → an error notify. This file is in no provisioning list — it ships only in this repo's payload. Pinned by `payload/copycode.test.mjs`.

## `.sandcastle/.pi/extensions/only-my-models.js` — the only-my-models filter (#1128)

**What it hooks:** the factory reads `$PI_CODING_AGENT_DIR/models.json` (default `~/.pi/agent`) and calls `pi.registerProvider(name, {...})` for every provider that lists at least one model, passing the file's `name`, `baseUrl`, `apiKey`, `api`, `headers`, `authHeader`, `compat` and exactly its models. Supplying `models` replaces the provider's built-ins, so `--list-models`, `/model` and `/advisor-models` show only the file's models; `enabledModels` never did that. CommonJS on purpose: pi's loader takes a `.js` file in `extensions/` but ignores `.mjs`.

**Defaults:** a model's omitted fields become `reasoning: false`, `input: ["text"]`, zero `cost`, `contextWindow: 128000`, `maxTokens: 16384`; every field the file sets (`thinkingLevelMap`, `cost`, `contextWindow`) is kept.

**Failure modes:** no `models.json`, or a provider with no models, registers nothing and leaves pi's built-ins; malformed JSON throws at load. Not in a provision list; the launcher ticket installs it. Pinned by `payload/onlymymodels.test.mjs`.

## `.sandcastle/.pi/extensions/prompt-history.ts` — the prompt-history fork (68 LOC)

**What it hooks:** two pi events — `input` (persist) and `session_start` (inject). Repo-owned per #374: `provision_repo_extensions` copies it only-when-absent, because a host mirror would overwrite repo edits on every provisioning run.

**Surface:** no tool, no command. Every real prompt — non-empty, not extension-injected, not a slash command — is saved to `~/.pi/agent/prompt-history.json`, newest first, capped at 5, duplicates moved to the front. On the next TUI session start the saved prompts are injected into the editor's history: ↑ cycles them in a brand-new session, ↓ returns to the draft.

**Touches / failure modes:** one JSON file in the container home — per-container state, not host state (a fresh container starts with empty history). A missing or corrupt file reads as empty; writes are best-effort and never throw.

## `.sandcastle/.pi/extensions/ask-user-question.ts` — the ask-user-question tool (#556)

**What it hooks:** registers the `ask_user_question` tool (label "Ask User Question", `exposure: "model-only"`) with its prompt snippet/guidelines, plus one `before_agent_start` reconciler that strips the tool from the active set when the session has no UI. It replaces the npm package `@juicesharp/rpiv-ask-user-question@2.15.0` (#556): the census's ≈ 5,067-char standing prefix drops to ≈ 1,420 for the same dialog surface. Repo-owned, provisioned by `provision_repo_extensions` (copy-only-when-absent, the #374 class).

**Tool surface:** `ask_user_question { questions: [1..4] }` — each question carries `question` (ending in '?'), `header` (≤16 chars), `options` (2–4 × `label` ≤60 chars + `description`), optional `multiSelect`; a stale `preview` field is accepted and ignored (old callers keep validating). The runtime appends a "Type something." free-text row to every question (a blank answer reads "(no input)") and Esc abandons; `multiSelect` renders each option as a `[x]`/`[ ]` row the user toggles, submitted via the appended `✓ Done` row. Labels `Other`, `Type something.` and `Next` are reserved and refused, as are duplicate questions/labels and every bound above — validation runs at execute, mirroring the package's reconciled bounds.

**Touches:** dialogs ride `ctx.ui.select`/`ctx.ui.input` only; reads no config, no env, writes no files.

**Failure modes:** no UI → an immediate `isError` ("no interactive UI … ask in plain chat") — the call never hangs and is never a silent decline; abandoned dialog → "User declined to answer questions" with `cancelled: true`; validation refusals → `isError` naming the bound. Headless runs also lose the tool entirely (the reconciler), so the error path is a safety net, not the normal headless shape.

**Owning suite:** `payload/askuserquestion.test.mjs` — registration, the serialized schema's bounds, execute-time bounds and reserved labels, stale-`preview` tolerance, the no-UI `isError`, answer/cancel/envelope shapes, the reconciler's strip/restore, and the compact renderers. Loads a byte-for-byte copy through a stub of the pi packages.

## `.sandcastle/.pi/extensions/advisor/` — the advisor tools (#557)

**What it hooks:** `.sandcastle/.pi/extensions/advisor/index.ts` registers the `ask_advisor` and `record_advisor_outcome` tools, one `session_start` hook (`session.ts`) that enables the advisor tools (`ask_advisor`, `record_advisor_outcome`) and never touches the session model, and one `before_agent_start` hook that owns the `advisor_invocation_settings` section (set when `ask_advisor` is in the active tool set, deleted otherwise — the standing cost follows the tool's presence). It replaces the npm package `pi-advisor-flow@0.14.3` (#557): the package's 4,258-char standing prefix drops to 1,699 for the surfaces the repo actually drives. Repo-owned, provisioned by `provision_repo_extensions` (copy-only-when-absent, the #374 class).

**Tool surface:** `ask_advisor { draft?, question?, followUpTo?, gitContext? }` — an empty call is a general review: the conversation (`buildContextEntries()`, falling back to the branch name) and the git working-tree state are supplied for it. `gitContext` selects the disclosure: `none`, `summary` (changed files, the default), or `full` (the patch, capped); `draft` rides along as an untrusted claim, never evidence; `followUpTo` + a new question continues one cached consultation by `adviceId` (a session-local map, 5-minute TTL, 8 entries — unknown or expired ids are refused). Answers return the advisor text with `details.adviceId` (+ `advisor`, `followUp`). `record_advisor_outcome { adviceId, adoption, validationStatus }` logs the settled outcome and burns the cached id, so one advice logs at most one outcome.

**Consult path (`.sandcastle/.pi/extensions/advisor/model.ts`):** `advisor.json` is read at call time (never cached across calls) for `advisor`, `advisorEffort`, `advisorFallbackModel`. The advisor model resolves through `ctx.modelRegistry` + `streamSimple`, else through `@earendil-works/pi-ai/compat` (`getApiKeyAndHeaders` + `stream` — a peer dependency, never bundled). One retry on the fallback model; both failures return an `isError` result naming each attempt; a missing `advisor.json` is a refusal (the advisor is explicitly configured, never defaulted).

**Redaction and caps (`.sandcastle/.pi/extensions/advisor/context.ts`):** every text that leaves the session passes the package's redaction set (PEM blocks, Bearer tokens, `KEY=value` assignments, URL credentials, AWS access keys, aws-secret patterns → `[REDACTED SECRET]`) before a byte cap: conversation 12,000, git block 6,000, tool-result snippets 400, draft 8,192 (UTF-8 safe).

**The `/advisor-models` command (`.sandcastle/.pi/extensions/advisor/commands.ts`, #595):** the one command #557 dropped that turned out to matter — an interactive picker (`ctx.ui.select`, no custom renderer) for the Executor model + effort (or "(follow the session model)" → the executor keys are omitted), the Advisor model + effort (required — the pick is what enables the advisor), and the optional fallback (or "(no fallback)" → the key is omitted). It merges over the existing `advisor.json` (unknown keys such as `advisorOutcomeLogging` survive) and writes two copies: the live copy `~/.pi/agent/advisor.json` — `model.ts` reads at call time, so the choice governs the very next `ask_advisor` — and the durable pick `.sandcastle/advisor.pick.json`, derived from `PI_CODING_AGENT_SESSION_DIR` (`<workspace>/.sandcastle/pi-sessions`), absent or misnamed parent → live-copy-only and the notification says so. The pick file is gitignored (`.sandcastle/.gitignore`, the `kg_env_hygiene` loop) because it is machine-local config; the staging seam's `advisorstage_promote` (`bin/lib/advisorstage.sh`, a shipped module) promotes it — secret-scanned — to the host's `~/.pi/agent/advisor.json`, stages the host copy to `.sandcastle/advisor.json`, and only then removes it (a staging failure leaves the pick pending, so the boot prefers it), so persistence costs no manual host step: run the command, then start the launcher as usual. That promotion runs on **all three** host paths since #617: provisioning (`bin/init-repo.sh` → `phase_interactive_scaffold` → `interactiveslice.sh` sources the module), every interactive start (`bin/tui.sh`) and every AFK start (`bin/afk.sh` — the same shipped module, the same call position after the preflight and before the image ensure; the `--preflight` probe still writes nothing; a promotion that cannot be written warns and the launch continues, and the pick survives that failure — the boot prefers it, the next launch retries and consumes it). The promoter lives in its own module because a provisioned repo receives only `SHIPMANIFEST_ENTRIES`: sourcing the installer-only phase module there would have died at the missing-lib guard on every launch, so the promoter ships with its two dependencies (`bin/lib/secretgate.sh`, `bin/lib/seamcontract.sh`) and `guards/shippedmanifest.test.mjs` holds the templates' transitive `source` closure to the manifest. Before #597 only provisioning called it, so a pick made after the last `bin/init-repo.sh` was lost at the next TUI start, the entrypoint's `~/.pi/agent/advisor.json` copy being taken from the previously staged file; a refused (secret-shaped) pick is warned about, removed, and leaves the last known-good host config and staged file in place while the launch proceeds (#62's warn policy, not a refusal to launch). Cancelling any prompt writes nothing; non-UI sessions no-op. After a completed pick the command activates the flow the way `/advisor` used to (#595 follow-up): it switches the session model to the picked Executor and applies its effort through `pi.setModel` / `pi.setThinkingLevel`, and re-adds `ask_advisor` / `record_advisor_outcome` to the active tool set. "(follow the session model)" leaves the model and effort untouched — and since #616 the option is the menu's first row only while no Executor is configured: with one configured the configured Executor is the pre-highlighted default and the option moves to the last row, so Enter on the default keeps the Executor, and picking the option names the removal in the completion message ("the configured Executor <ref> was removed"). An Executor the registry cannot resolve or that lacks credentials is still saved but not switched, and since #616 the notification leads with the failure as a warning — "the Executor was not switched …", the session keeps its current model, the saved pick is named after it — so the files-and-session divergence never reads as the success line. The bare `/advisor` stays retired (#557 dropped its flow machinery by design; this is the activation half it kept).

**The session model is the user's (`.sandcastle/.pi/extensions/advisor/session.ts`, superseding #608):** #608 had `registerSessionStart` re-apply `advisor.json`'s `executor` + `executorEffort` on every `session_start` (`startup`/`new`/`reload`), so a saved pick became the model a new session opened on — but that made `/new` overwrite the user's default model with the Executor, the reported symptom. The hook now only re-adds the two advisor tools on every session (including `resume`/`fork`) and never switches the model or the thinking level: `/new` opens on the launcher's `pi --model` default, and the Executor keys govern `ask_advisor` only. The deliberate model switch stays in `/advisor-models` (`pi.setModel` / `pi.setThinkingLevel` at pick time), and the `model_select`/`thinking_level_select` sync in `commands.ts` still records the user's own selections as the saved Executor — so the two hooks no longer fight: the config follows the user, never the reverse.

**Outcome log (`.sandcastle/.pi/extensions/advisor/outcomes.ts`):** entries append to `~/.pi/agent/advisor-outcomes.jsonl` in the package's shape — `{adoption, adviceHash, timestamp, trigger, v: 1, validationStatus}` — with `adviceHash` an HMAC-SHA256 (salted by a link-created 32-byte `advisor-outcomes-salt` file) over the advice text, so the log carries no verbatim advice. The log rotates at 1 MiB, keeping the last 1,000 lines. Logging honors `advisorOutcomeLogging` (the package's default-off preserved): disabled, the tool answers "disabled" and writes nothing.

**Failure modes:** unknown/expired `followUpTo`, a missing follow-up question, a misused `followUpTo` combination, an invalid adoption/validation value, and a disabled log are all `isError` refusals — never silent writes; consult failures are `isError` results naming both attempts.

**Owning suite:** `payload/advisortool.test.mjs` — registration, the `session_start` tools activation (every reason turns the advisor tools on and never switches the model, the effort, or notifies), the section set/delete and its ≤350-char budget, the empty-call review shape, call-time config reads, draft untrusted/redacted/capped, conversation and git redaction, `gitContext` levels, `followUpTo` reuse and refusals, fallback and double-failure, the compat path with credentials, the missing-config refusal, outcome shape/path/salt/hash determinism, the logging switch and rotation, independent adviceIds, and the #616 pins — the configured Executor as the menu's pre-highlighted default with follow-session last, the removal named on a follow-session pick, the failed switch leading the notification as a warning while the pick stays saved, and the end-to-end symptom replay (a `/new` with a saved Executor still opens on the launcher default; only the deliberate `/advisor-models` pick moves the model; a follow-session pick removes the Executor keys, silently). Loads the modules through a stub of the pi packages and a stubbed `@earendil-works/pi-ai/compat`, so it runs where the real runtime is not installed.

## `.sandcastle/entrypoint.sh` — the container entrypoint (82 LOC, rendered)

**What it is:** the `ENTRYPOINT` of both images (interactive CMD: the stop-path holder; AFK CMD: `sleep infinity`). Rendered from `bin/lib/slice/tpl/entrypoint.sh.tpl` by the interactive slice's `render_entrypoint` with `seam_entrypoint_render_values` — the sandbox home, the workspace mount point, the config stage and the pi-config tail, declared once in `bin/lib/seamcontract.sh`. The rendered artifact is what the Dockerfiles copy; the template is the tracked source.

**What it does before `exec "$@"`:**

1. **Config staging copy**: `models.json` from the read-only stage → `~/.pi/agent/models.json`, chmod 444 (pi core never writes it); the advisor config → writable but ephemeral (changes die with the container). The advisor copy prefers a pending pick: a `<workspace>/.sandcastle/advisor.pick.json` present at boot wins over the staged file (the pick is the only generation carrier across a boot — every boot is a fresh container); no pending pick → the staged `advisor.json`, as before. Both steps conditional on presence: missing advisor config → defaults; missing models config fails later, at the launcher pre-check and the runner's guard. The entrypoint never removes the pick — consumption stays the host promotion's job.
2. **First-boot tmux.conf** — tmux present and no `~/.tmux.conf` → write the sandbox defaults (csi-u extended keys, mouse off, escape-time 0, focus events, status off, window-size largest, RGB/extkeys/utf8 features, set-titles, set-clipboard) (#234/#240/#241/#243).
3. **`PI_CLIPBOARD_OSC52=1`** — the OSC52 clipboard pipe `/copycode` and the TUI ride.
5. **`exec "$@"`** — the wrapper never inspects or wraps the command.

**Failure modes:** every step is conditional or best-effort; the only unconditional work is the mkdir and the config copies, which tolerate absence. Until #1332 a Tailscale userspace bring-up step and its `ts_name_label()` naming twin also lived here; the sandbox's tailnet membership is retired (the Mac is the tailnet's only node) and both are gone — the container never touches the tailnet.

## Pointers instead of copies

- **The herdr fork** — `.sandcastle/.pi/extensions/herdr-agent-state.ts`: its contract, invariants and transport-only diff vs the official extension are owned by [`herdr/README.md`](../../herdr/README.md). Not restated here.
- **The patch payload** — `.sandcastle/pipatch.mjs` (rendered from `tui-run/src/pipatch-cli.mjs`): the image build's fail-closed edit of the installed pi renderer, one `RUN` step in `Dockerfile.tpl`; its contract is in [`tui-run/README.md`](../../tui-run/README.md). Not an extension, not a runner.
- **The runners** — `.sandcastle/main.mts` (headless) and `.sandcastle/tui.mts` (interactive, rendered from `tui-run/src/tui.mts.tpl`): the AFK runner's contract is [`afk-run/README.md`](../../afk-run/README.md), the TUI runner's [`tui-run/README.md`](../../tui-run/README.md).
- **The seam values** — every path-level literal the entrypoint bakes declares once in `bin/lib/seamcontract.sh` (pinned by `bin/lib/test/seamcontract.test.mjs`); this page names the tokens, never the values.
- **The pi-work wrapper and the stop-path holder** — baked into the interactive image from the part templates `bin/lib/slice/tpl/piwork.sh.tpl` and `bin/lib/slice/tpl/hold.sh.tpl` (rendered in as `PIWORK_PRINTF_ARGS`/`HOLD_PRINTF_ARGS`, alongside `gitcred.sh.tpl`/`tstrial.sh.tpl`/`gitleaks.tpl`); the holder's contract is in the GLOSSARY.

## Index

- **Pinning suites**: `guards/servicefolder.test.mjs` and `bin/lib/test/seamcontract.test.mjs`.
- **Map**: `docs/architecture/domain-map.md` — the scaffold-tree row (where these files run) and seam 1 (the interactive boundary the payload rides).
- **Provisioners**: `bin/lib/slice/interactiveslicelib/provision.sh` — `provision_herdr_fork`, `provision_skill_tool`, `provision_repo_extensions`; the loose-extension staging and symlink refusal sit in `bin/lib/slice/interactiveslicelib/stage.sh`; `render_entrypoint` stays in `bin/lib/slice/render.sh`.
- **Consumers**: `bin/lib/slice/tpl/Dockerfile.tpl` and `bin/lib/slice/tpl/Dockerfile.afk.tpl` (the COPY steps), `tui-run/src/tui.mts.tpl` (the start-hook re-sync).
- **Tests**: `guards/scaffoldjs.test.mjs` (this page's lockstep pin, plus the payload's `node --check` render surface), `guards/npmpackagecensus.test.mjs` (the census above vs `NPM_EXTENSIONS`), `bin/lib/image/test/interactivebuild.test.mjs` (the in-image extension probe), `tui-run/test/agentsregistry.test.mjs` (the registry mount and warning), `payload/askuserquestion.test.mjs`, `payload/advisortool.test.mjs`, `payload/skilltool.test.mjs`, `payload/copycode.test.mjs`, `payload/onlymymodels.test.mjs`, `bin/lib/test/tsname.test.mjs` (the entrypoint's naming twin).
- **Excluded on purpose**: `.sandcastle/.pi/extensions/herdr-agent-state.ts` → [`herdr/README.md`](../../herdr/README.md).
