# Spec: provider-generic scaffold — copy-all providers, derived key gate, qualified refs

**Status:** Ready for `/to-tickets` — assembled from wayfinder map [#73](https://github.com/MigukNamja/run-pi-in-colima/issues/73) (tickets #74–#88), 2026-10-19. No new decisions here; every clause below is a closed ticket's answer.
**Scope:** decision-complete design for the build effort. This document changes no code.
**Companions:** [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) (amended in place) · [ADR-0006](../adr/0006-copy-all-providers.md) (copy-all — written by the build this spec drove) · [GLOSSARY.md](../../GLOSSARY.md) · [`install-refactor.md`](install-refactor.md) §5/§6 (the single-provisioning installer this extends)
**Research:** [`provider-generic-blast-radius.md`](../research/provider-generic-blast-radius.md) · [`sandbox-provider-reachability.md`](../research/sandbox-provider-reachability.md) · [`tensorx-provider-entry.md`](../research/tensorx-provider-entry.md)

## 1. Problem Statement

A user runs pi on their Mac with several providers configured in `~/.pi/agent/models.json` — a hosted coding provider, a second hosted provider, a model server running on the Mac itself. The installer only ever copied **one** of them: the scaffold's `models.json` is written as `{providers: {greenpt}}`, the key gate knows one key name plus `GH_TOKEN`, and model references carry GreenPT-shaped assumptions.

So everything else in the user's pi config is silently dropped. A reference the user already wrote — the host's `advisorFallbackModel` naming a second provider, a launcher flag naming one of its models — resolves on the host and is **inert** inside the sandbox, failing at request time with an unknown-provider error rather than at install time with something a human can fix. Making a second provider work meant hand-editing the generated scaffold, and a later installer run would clobber that by hand-writing the one-provider file again. On the machine this spec was written from, the identical `models.json` entry that answers `pi -p` on the Mac returned nothing in the sandbox for exactly this reason.

## 2. Solution

The scaffold carries **every** provider the host has. One installer run reads the host `models.json` and writes the sandbox's copy as the host's own `providers` object, translating only the addresses that cannot work from inside a container. The key gate stops being a hardcoded list and becomes a **derivation**: one real key per copied provider, its name computed from the provider name, with `GH_TOKEN` the single exempt name. Model references become `provider/id`, resolved against the copied set at install time and baked into both launchers, so a bad reference fails the run instead of the request.

The result: a user with any non-empty provider set gets a sandbox where the references they already wrote resolve, whether the provider is reachable over the internet or running on the Mac. Nothing is required of them beyond the keys their own config already names.

## 3. User Stories

1. As a pi user with two hosted providers, I want both copied into the sandbox, so that a model reference to either one resolves without me editing generated files.
2. As a pi user with a model server on my Mac, I want it copied and addressable from inside the sandbox, so that a local model is usable in AFK runs.
3. As a pi user, I want the provider set derived from my host config rather than a fixed list, so that adding a provider on the Mac is all it takes.
4. As a pi user, I want a provider I declared keyless to stay keyless in the sandbox, so that I am not asked for a key that does not exist.
5. As a pi user, I want my local server's `localhost` URL to reach the Mac from inside the container, so that the copied entry is usable as-is.
6. As a pi user, I want the installer to leave my host config alone, so that the two views of one file stay correct.
7. As a pi-user, I want the run to tell me exactly which keys are missing and where to put them, so that the fix is one paste.
8. As a pi user, I want every missing key named in one refusal, so that I do not fix keys one run at a time.
9. As a pi user, I want the run to never edit my `.env`, so that my secrets stay mine and the file stays write-once.
10. As a pi user re-running the installer after adding a provider, I want to see what changed and what it costs me, so that I know whether an image rebuild is coming.
11. As a pi user whose provider set has not changed, I want the report collapsed, so that a no-op run looks like one.
12. As a pi user who removed a provider, I want its stale key named and left alone, so that the report informs without destroying.
13. As a pi user, I want the `--model` I pass to be validated against the copied set before anything is built, so that a typo fails fast and loudly.
14. As a pi user with a provider whose model ids contain a slash, I want my qualified reference to split once, at the provider, so that the provider's own id survives intact.
15. As a pi user with a provider whose model ids contain a colon, I want that id to be nameable, so that a real model is not unreachable.
16. As a pi user, I want thinking level to come only from `--thinking`, so that a model id and a reasoning level can never be confused.
17. As a pi user in a repo whose only provider is not GreenPT, I want to be told to pass `--model`, so that the run does not fail on a default that does not exist.
18. As a pi user, I want the same model reference in interactive and AFK modes, so that a session and an overnight run behave alike.
19. As a pi user, I want the guard lists in my launchers to match the keys I actually have, so that a copied key is not leaked into the sandbox's process environment.
20. As a pi user with a keyless provider, I want the guard lists to ignore it, so that nothing asks for a key that does not exist.
21. As a pi user, I want a `!command` credential refused with an explanation, so that I do not ship a credential helper into a container that cannot run it.
22. As a pi user with an empty `apiKey`, I want a distinct message, so that I understand my whole file is being rejected rather than one provider.
23. As a pi user with a provider that declares no credential at all, I want that reported as a fact rather than a failure.
24. As a pi user with a server on my Mac, I want a warning when my provider's address is link-local, so that I am not surprised by a timeout.
25. As a pi user with a server on my Mac, I want to be told the two things that server must do, so that a `Host`- or bind-related failure is not a mystery.
26. As a pi user, I want the README to carry the concrete host-side fix, so that the docs and the report agree without duplicating each other.
27. As a pi user, I want my installer never to probe a provider over the network, so that a provisioning run stays offline and fast.
28. As a pi user, I want a non-chat-only provider copied without ceremony, so that its presence in my config is not treated as an error.
29. As a maintainer, I want the provider parsing in one place, so that "which keys are required" has a single owner.
30. As a maintainer, I want the key-name rule to be a function of the provider name, so that provider-to-key stays injective and the mapping is checkable.
31. As a maintainer, I want an invalid provider name or model id to fail the run, so that bad data never reaches generated JavaScript.
32. As a maintainer, I want the offline test suite to cover the whole gate and the whole translation rule, so that a regression is caught without Docker.
33. As a maintainer, I want one live probe run by hand per effort, so that end-to-end reality is proven as evidence, not asserted as a gate.
34. As a maintainer, I want the decisions recorded in ADRs and the glossary, so that the next reader cannot "fix" the single exemption or re-invent the sentinel.
35. As a maintainer of a repo whose providers go down, I want the failure mode documented, so that failover policy is a later, separate decision.

## 4. Implementation Decisions

### 4.1 Copy-all

- The scaffold's `models.json` is written as the **host `models.json`'s `providers` object verbatim** — every provider, no allowlist, no omission. The only permitted edit is the loopback translation below. `generate_models_file()` stops selecting one provider by name.
- **Any non-empty provider set is valid.** GreenPT stops being mandatory (it remains the default *choice* of model, not a requirement). `GH_TOKEN` is still always required.
- **Copied provider data is untrusted input.** Provider names and model ids are validated before anything is generated (see §4.4); a violation refuses the run naming the provider and the offending value, because ids are baked straight into generated JavaScript.
- **Loopback translation:** for a provider whose `baseUrl` host is `localhost`, any `127.0.0.0/8`, `0.0.0.0`, or `[::1]`, the host component is rewritten to `host.docker.internal`, preserving scheme, port and path. Only the host component changes; credentials are untouched; the translation is unconditional and needs no network. The host file keeps `localhost` (correct on the Mac), so one host file yields two correct views.
- **Link-local addresses** (`169.254.0.0/16`) keep a warn-and-continue line naming the provider and `host:port` — the one classification that cannot be fixed by translation.
- **No install-time probe, ever.** Reachability is a serving-side property; every plausible LAN peer timed out exactly like an unroutable control, so the installer classifies strings and nothing more. A provider that is down, non-chat, or unreachable is discovered at request time by pi, whose behaviour is documented below.

### 4.2 Keyless providers and credentials

- **The keyless sentinel is the literal string `"no key required"`** in a provider's `apiKey`, and nothing else: not name-equality, not a `baseUrl` rule, not a scaffold-side declaration. A keyless provider is copied verbatim, contributes **nothing** to the required set, `.env.example` and the launcher guard lists, and is reported as keyless. The README carries the spelling.
- pi's own documented dummy (`"apiKey": "ollama"`) is **refused**, with the exact replacement named and a paste-ready `jq` command in the report.
- **`!command` credentials are refused.** Measured: the command runs once per request, uncached, inside the container, where 1Password/Keychain and host paths do not exist. The message says what to do instead.
- **An empty string gets its own message**: it makes pi reject the entire `models.json` (`invalid_state`, zero models), which is a different failure from one missing provider.
- **An absent `apiKey` is soft**: copied verbatim, never fatal, reported as *no credential declared* with both readings spelled out.
- Required names come **only** from declared `${…}` references in the copied providers. A name that is declared but missing from `.env` is a missing key, never a keyless provider.
- The provider set is **parsed once** into `required` / `keyless` / `no_credential` / `violations`, in one structural module (`bin/lib/providerkeys.sh`, node — already required everywhere; jq stays installer-only). The existing provider-blind grep (`json_apikey_literal_in`) survives only for `advisor.json`'s warn site and does not become dead code; the *secret-shape matcher* glossary entry is corrected to say that this file now dies structurally, not by grep.

### 4.3 The key gate

- **Required key names are derived, not written down:** one name per copied provider that declares a reference, in provider order, deduped, **plus `GH_TOKEN` checked separately** with byte-identical wording. The derivation replaces every hardcoded list; `envcheck.sh` keeps classification, refusal and parsing, and gains an optional provider label for attribution.
- **The naming rule is a function of the provider name: `<PROVIDER>_API_KEY`, exactly.** The declared reference's stem is compared ignoring case and `_`/`-`/`.`; a non-canonical reference **fails loudly** and the user fixes `models.json` (the installer never rewrites it); **duplicate names are refused**, so provider→key stays injective. A `${GH_TOKEN}` used as a provider key is refused by the same rule.
- `models.json` is validated **before** `.env` is gated.
- `.env.example` gains generated provider lines **above** the `GH_TOKEN=` anchor, leaving `envexample.sh` untouched.
- **Both launchers assert three-way equality**: `canonical(provider names) == declared references == baked guard names`. The guard list's three hardcodings collapse to one derivation, so only real keys are scrubbed from the sandbox's process environment.
- **`.env` stays write-once** and is `chmod 600` every run. Missing keys are **reported and left**, with the exact line and a paste-ready command; all missing keys are named in **one** refusal, which runs before provisioning and which `--yes` does not bypass; `GH_TOKEN`'s wording stays separate and byte-identical; a stale key for a removed provider is reported and left, never deleted.
- `.env.example` is rewritten every run, so new provider lines appear on their own.

### 4.4 Model references

- **The scaffold always writes the qualified `provider/id` form**, computed once against the copied set and validated exactly at install time. Never fuzzy.
- Resolution walks the copied provider names; a prefix counts as a provider **only** when a provider by that name exists, so a provider's own slash-bearing id (`tensorx/deepseek/deepseek-v4.1-flash-1017`) splits once and survives.
- **Charset:** provider-qualified model references keep `^[A-Za-z0-9._:@/-]+$` — `:` and `@` are allowed, because a real model id (`…GGUF:UD-Q4_K_M`) is otherwise unnameable and a colon-bearing provider key was measured to resolve.
- **The guard is exact-remainder validation, not the charset:** the text after the provider prefix must be an **exact** copied model id. pi strips a trailing `:<level>` only when the id does not exist exactly (measured: with `m:high` in the set, `p/m:high` and `p/m:high:high` both sent `m:high` unchanged; with only `m` present, both unwound to `m`), so a tail that looks like a level is refused when it is not also a copied id.
- **Thinking level never comes from an id — only from `--thinking`**, which is what both launchers already do. A level-looking tail is matched against `off|minimal|low|medium|high|xhigh|max` only to choose the message (`pass --thinking high` versus listing the copied ids).
- **Two new validation rules:** copied model ids are held to the same charset (refuse the repo, naming provider and id), and **provider keys use the same class minus `/`** (`^[A-Za-z0-9._:@-]+$`) — a `/` in a provider key is refused with an error, measured unreachable (it lists but answers `Model "a/b/m1" not found`), while `:` stays legal in keys.
- pi itself will not catch a bad `--model`: measured, it warns (`Using custom model id`) and sends the request anyway. This validation is the only guard.
- **The launchers stop computing the reference at runtime**: `tui.mts.tpl`'s `MODEL_REF` ternary is deleted (the parameterized model is already qualified), AFK stops passing a bare ref (`parameterize.awk`'s emission and stock-init's match line move together), and the `glm-5.3-flash` default stays a named choice but is **validated** — a repo whose copied set lacks it must pass `--model`.
- `advisor.json` is copied without validation. Its cross-provider `advisorFallbackModel` (which today names a provider the scaffold lacks) becoming live is the point of this effort, and the live probe in §5 exercises it; validation was declined as *liveness now, not drift later*.

### 4.5 Re-provisioning

- **The baseline is read off the disk**: `.sandcastle/models.json` as it sits one line before the run overwrites it — the file the previous run left, git-tracked, unlike `.env`. Never a marker file, never a `--previous` flag. A repo that has never run copy-all reports a **first copy-all run**, not a fabricated `0 → n`. A hand-copied file is a valid baseline.
- **The report always prints, collapsed when unchanged**, and carries the delta plus its **rebuild consequence**: a changed `models.json` invalidates the image hash, and `--skip-build` leaves the rebuild to the launchers.
- Composite with §4.4: `models.json` validation still stops a re-run whose default or `--model` resolves through a removed provider (naming the copied providers and ids), while `advisor.json` stays warn-only.

### 4.6 Host-local providers

- A translated provider gets **one note line** in the report stating the **container's two requirements**: the host service must bind where the container can reach it *and* accept `host.docker.internal`. Phrased as requirements, not as one vendor's flag, so a firewall or TLS failure is not misattributed; it points at the README.
- **The remedy lives in exactly one place**, the README's existing `## Host prerequisites` list: the measured `--allowed-host host.docker.internal` example plus a "start the server before you launch the sandbox" clause (availability is the one need a local provider has and a remote one does not).
- No gate, no probe, no launcher check, no wizard: a local provider stays valid and offline-checkable, and its failure is a runtime one the server itself explains.

### 4.7 Documentation and vocabulary

- **ADR-0002 is amended in place** (clauses 1–2 only; single-source, no-inheritance and fail-closed all survive) to name `GH_TOKEN` as **the one exemption from derivation**, so a future reader cannot "fix" it and break the wording contract.
- **ADR-0006 is new**, holding the copy-all decision: the sentinel, the naming rule, the translation, the report-as-migration-tool clause (reports the delta, refuses on a broken reference, never edits `.env`), the host-local two-condition note, and the **rejected** per-repo opt-out (no declaration lever — copy-all is the intent). It is separate from ADR-0002 because copy-all is separately reversible from the key rule.
- **GLOSSARY gains** *copied provider set*, *provider key name*, *required key set*, *keyless provider*, *keyless sentinel*, *loopback translation*, *model reference*; **key gate** is rewritten (it was wrong three ways); the stale *secret-shape matcher* entry is corrected; **default provider is dropped** as a term because the concept is deleted.

## 5. Testing Decisions

**What makes a good test here:** the offline suite asserts **generated artifacts and refusal text** — what the produced `models.json`, `.env` plan, guard list and launcher goldens contain, and what the run says when it refuses. It never reaches the network and never dials a provider, so a provisioning test stays a pure function of its fixture. The highest existing seam is preferred: the fixture-driven harness that already drives the installer and compares goldens. One **new** seam is added, and it is the only one: the provider-parsing module, exercised directly as a pure function.

**Seams (all decided in tickets, none new beyond the module):**
1. `bin/lib/providerkeys.sh` — the single structural owner of `required` / `keyless` / `no_credential` / `violations`, translatable and assertable in isolation.
2. The installer's generated-file goldens (`models.json`, `.env.example`, both launchers) — existing seam.
3. The offline `npm test` harness with provider-shaped fixtures — existing seam; the repo has **no CI**, so "gated" means green on the host.
4. Live end-to-end by hand — **not a seam**, not a gate: a one-off evidence run.

**Tier A — offline (`npm test`, 224 cases green in ~22 s before this effort):**
- The two-provider refusal matrix: the second provider's missing key, its quoted placeholder, all missing keys named in **one** refusal, `GH_TOKEN`'s wording byte-identical.
- `<PROVIDER>_API_KEY`-exactly: stem comparison ignoring case and separators, loud failure on a non-canonical reference, duplicate names refused.
- The three-way equality `canonical(provider names) == declared references == baked guard names`, in both launchers.
- Copy-all equality with the host fixture, keyless providers copied verbatim and excluded from `.env.example`'s required lines and from the guard lists; the sentinel accepted; `"ollama"`, `!command` and `""` each refused with their own message; absent `apiKey` reported as *no credential declared*.
- `envexample`'s third key line sits above the `GH_TOKEN=` anchor.
- `parameterize` emits a single derived multi-name guard list; regenerated goldens for both launchers, plus the real provider entry frozen as a data golden.
- Loopback translation: `localhost`, `127.0.0.0/8`, `0.0.0.0` and `[::1]` rewrite host-only, preserving scheme/port/path, with the two-condition note present for a loopback fixture and absent for a non-loopback one; link-local warns.
- The seven reference/charset cases: a colon-bearing id end to end; a level-shaped tail refused when not a copied id and **accepted when it is one**; an out-of-charset id refused; a `/` provider key refused; an `@`-bearing id accepted; regenerated goldens.
- The installer's provider-by-name probe generalized to the copied set, in **both** images (`afk.sh`'s quick check included; `tui.sh` unchanged).
- `piconfig` proves a provider's slash-bearing id splits once.
- Fixtures stay on `example.invalid` but are provider-shaped.
- A re-provisioning case: first-run report, unchanged report collapsed, delta plus rebuild consequence, missing keys reported-and-left, stale key reported-and-left.

**Tier B — live, once, by hand (evidence, never a gate):** the host leg is done (#76: `pi auth check` ready, a real `pi -p` completion on the Mac). Remaining: inside the interactive image, one direct completion with the entrypoint overridden and the key passed as an environment variable; then, container-only, a **live executor** whose **advisor primary** is dead — forcing one advisor consultation to fail over to the cross-provider fallback reference and answer (leg redesigned in #95: the fallback guards advisor consultations only, never the chat loop, so the executor must stay alive while the advisor's provider is killed). Measured: under $0.001 of spend per case, so the real cost is one image build plus Docker, which the driving sandbox lacks — **Tier B is a host handoff**. `pi auth check` was measured to be local-only (it never contacts upstream), so it cannot substitute for a completion. No key is baked into an image or logged.

## 6. Out of Scope

- **Cost- or quality-based routing between providers**: this spec makes providers *available*, not *chosen*.
- **Replacing GreenPT or migrating the incumbent**: no default is switched away from it; it stops being a hard requirement for having a scaffold at all.
- **Non-chat provider models** (embedding, transcription, speech): copied without ceremony like any other provider, but not shortlisted or exercised.
- **Provider-down failover policy**: the measured behaviour is documented (a refused endpoint reports `Connection error.` and exits 1 after ~14 s; a packet-swallowing one hangs; pi never silently substitutes another configured model; `advisorFallbackModel` does fire on a request-time failure), but choosing a policy is deferred to the open research ticket **"Research: what a sandbox run does when its provider goes down"**.
- **Validating `advisor.json`**: declined, see §4.4.
- **LAN reachability classification and install-time probes**: ruled out by measurement, see §4.1.

## 7. Further Notes

**Gaps surfaced, not papered over** (the map's residual fog, for the build to leave visible):
1. **The currency caveat has no home.** pi's model-cost schema has no currency field, so GreenPT's EUR costs are already rendered as USD (a pre-existing understatement). The recording ticket closed without naming where this is written down; the build should either write it into the models.json documentation or rule it out explicitly.
2. **The host's wider pi config is unexamined.** Whether host `settings.json` model cycling or scoped-model settings need provider-aware handling was never sharpened into a ticket; it is not required by this spec's destination.
3. **One residual from the host task**: the export block's durability across a fresh login shell was printed to a terminal but not captured, so it is recorded as unproven rather than asserted. Re-check with `zsh -lic 'printf "%s\n" "${TENSORX_API_KEY:+set}"'` (expect `set`).
4. **Order of operations for this repo**: `bin/init-repo.sh` currently writes a one-provider `models.json`, so until this spec is built, re-running the installer would clobber the three-provider copy already committed here.

**Handoff** — the build runs through the repo's documented chain (`/to-spec` → `/to-tickets` → implement), with the split AGENTS.md requires:
- **Agent:** the whole build — copy-all, the parsing module, the gate, the references, the report, the docs and ADRs, and Tier A.
- **Human (one host run, at the end):** the Tier-B probe inside the interactive image, and the on-Mac local-server restart step the README documents (`--allowed-host host.docker.internal`). The host-side provider entry is already done and proven.
