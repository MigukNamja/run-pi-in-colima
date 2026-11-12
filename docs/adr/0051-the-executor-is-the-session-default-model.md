# ADR-0051: the Executor is the session's default model — reapplied at `session_start`, never written to settings

**Status:** Accepted · 2026-11-12 · part of #608, follows #595 and #597 · relates ADR-0050 (the pick is promoted on the launch path), ADR-0007 (config is mounted, not baked) and ADR-0004 (launchers are rendered and carry the installer's `--model`)

## Context

`/advisor-models` (#595) switches the session model to the picked Executor through `pi.setModel`, then `/new` put the session back on the model the process was started with. The pick was not lost — it was written to `advisor.json` — but nothing read it back at session start, so the Executor lasted until the next `/new` and no longer.

Two facts made that the expected outcome rather than a bug in the command:

- **`pi.setModel` is explicitly session-scoped.** The API contract says the change "is recorded in session history and restored when that session is resumed, but it does not change the configured `defaultProvider` or `defaultModel` used by new sessions." `/new` builds a fresh session runtime, whose model comes from settings (`defaultProvider`/`defaultModel`) — and the interactive launcher bakes the installer's choice into the process argv (`pi --model __MODEL_REF__ --thinking __THINKING__`, `tui-run/src/tui.mts.tpl`), so the installer's model is what a new session opened on even when settings said nothing.
- **Writing the default into settings was the wrong lever here.** In this slice `~/.pi/agent/settings.json` is a stage copy of the tracked `.sandcastle/.pi/agent/settings.json`, refreshed at every container start (`tui-run/src/tui.mts.tpl`'s `onSandboxReady`, the mirror of ADR-0007's config copy). An in-container write would be overwritten at the next start and is not durable; making it durable would mean a second pick-and-promote writer for a second file, and a sandbox writ gaining authority over the host's settings — exactly the authority ADR-0050 was written to keep out of the container.

The durable, already-promoted artifact is `advisor.json`: the pick's promotion (ADR-0050) carries it to the host and stages it for the next launch, and the entrypoint copies it to `~/.pi/agent/advisor.json` at container start. It already names the Executor and its effort.

## Decision

**The advisor extension owns one `session_start` hook (`.sandcastle/.pi/extensions/advisor/session.ts`) that makes the configured Executor the model a session opens on.**

1. **It applies on `startup`, `new` and `reload`.** Those are the reasons when the process is establishing a session's model from configuration; the hook reads `advisor.json`, resolves `executor` through `ctx.modelRegistry`, calls `pi.setModel`, and applies `executorEffort` through `pi.setThinkingLevel`. That makes the Executor the default in the observable sense the user asked for — every `/new` and every fresh start opens on it — without a settings write.
2. **`resume` and `fork` are left alone.** A resumed session's model is part of the session being restored (pi restores it into the runtime); a fork copies that runtime. Overriding either would silently rewrite a session the user explicitly reopened.
3. **Absent `executor` means absent behaviour.** `"(follow the session model)"` omits the key, and the hook does nothing to the model — the session keeps whatever the launcher or `/model` gave it. The advisor tools are still switched on.
4. **The advisor is switched on with the model.** The same hook re-adds `ask_advisor` and `record_advisor_outcome` to the active tool set. A configured `advisor` key is the "the advisor is on" signal (its absence is the only "off" state the surface has), so a new session has the tools and the `advisor_invocation_settings` section without running `/advisor-models` again.
5. **A session already on the Executor is silent.** If `ctx.model` already matches, no `setModel` is issued (no spurious model-change entry in the transcript) and no notification fires; the configured effort still applies. Otherwise an info notification names the switch, and a model the registry cannot resolve or that has no credentials produces a warning and leaves the session on its current model — the launch is never blocked, the same #62 policy the promotion path follows.
6. **One implementation, two call sites.** The command's post-pick activation and the session-start restore both go through `session.ts`'s `applyExecutor` / `activateAdvisorTools`, so the messages, the credential check and the effort cast cannot drift between "you just picked it" and "a new session is opening on it".

## Consequences

- `/advisor-models` now means "this is my model": the pick applies to the current session, to every `/new` in the same process, and to every later launch — the last leg is ADR-0050's promotion, which is what makes `advisor.json` current in the first place.
- A session deliberately opened on another model with `/model` still reverts to the Executor at `/new`. That is the requested behaviour (the Executor is the default), but it is a default: `/model` remains the per-session override, and changing the default means running `/advisor-models` (or choosing follow-the-session).
- No settings key, no second writer, no host step. The feature reads the config file ADR-0007 already mounts, so the whole decision is inside the extension — nothing to ship in `bin/`, no manifest entry, no golden.
- Tests: `test/advisortool.test.mjs` owns the hook — `startup`/`new`/`reload` apply model + effort + tools with the info notification, `resume`/`fork` change nothing, an already-matching model is not switched again, an unresolvable or credential-less Executor warns and keeps the session model, and a config without `executor` still enables the advisor tools. The registration assertions pin the hook's presence so a dropped restore fails the suite.
