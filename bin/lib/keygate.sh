# keygate.sh — the installer's key-gate phase (slice ⑤ of the installer
# split, #131 — lands last: the hottest block, moved only after #125 and #126
# settled its content; the shape proofs were slices ①–④, bin/lib/afkslice.sh,
# bin/lib/interactiveslice.sh, bin/lib/launchers.sh, bin/lib/modelsfile.sh).
# Installer-PRIVATE: never shipped to provisioned repos, never in the
# manifest. Sourced by bin/init-repo.sh alone.
#
# phase_key_gate
#   One entry function, explicit args in: none — the phase's inputs are the
#   config globals (below). Pure file/string work: pk_parse and pk_model_ref
#   are node one-shots, the matrix is grep/classify — no docker, no npm
#   registry, no network.
#   Config globals in: REPO (the checkout), MODEL + MODEL_EXPLICIT (the
#     model-reference resolution and the removed-provider guard: an explicit
#     --model is a deliberate re-choice, a default that would silently rebind
#     refuses).
#   Globals OUT — the rest of the installer reads them after the phase
#     returns, so they MUST be global:
#     ENV_DIR, ENV_FILE, ENV_EXAMPLE — the §6 paths (the done banner and the
#       re-provisioning path read ENV_FILE);
#     MODELS_SRC — the host config path (the models-file phase consumes it
#       later, #130);
#     MODEL_REF — the resolved qualified provider/id (the scaffold, the AFK
#       pass and both launcher renders bake it, #92);
#     PK_REQUIRED_LIST (pk_parse's bucket) — the derived names the canonical
#       template, the validation matrix and both launcher renders draw from
#       (#90/#91).
#   Ordering constraints (the orchestrator's sequence enforces them; the
#     phase assumes them): the gate runs BEFORE any build, and models.json
#     is validated BEFORE the Dockerfile render. docker stays checked AFTER
#     the key gate (a bad key never pays for a daemon probe) — that check
#     and the /Users + git-identity warnings stay installer-side.
#   Orchestration (verbatim from the installer section it replaces): the
#     host parse (pk_parse) + verdict die/print (PK_REFUSAL_TEXT rendered,
#     values never echoed; PK_NOTES printed via the caller's info channel) →
#     the per-provider endpoint summary → the model-reference resolution
#     (pk_model_ref) + removed-provider guard (#93) + stale-key warn
#     (pk_stale_env — reported and LEFT, .env is never written to) → the
#     canonical env template + .env create-once + chmod 600 → .env.example
#     rewrite (user-owned issue-tracker block preserved, #37) → .gitignore
#     lines → the validation matrix (env_require_provider_keys +
#     env_require_key GH_TOKEN — one refusal for all provider keys,
#     --yes never bypasses).
#   Verdict buckets set: the globals OUT above; everything else is
#     providerkeys'/envcheck's own contract.
#   Dies on refusal (host die()): tool-missing (jq/node), host config
#     missing/empty, credential violations (rendered verdict), model
#     reference refused, silent-rebind guard, the validation matrix —
#     fail-closed (ADR-0002/0006); on a fresh repo the template .env is
#     created and then validation fails — nothing else is provisioned until
#     the key(s) are pasted in.
#
# Dependencies: pk_parse/pk_model_ref/pk_prev_model_ref/pk_stale_env
#   (providerkeys.sh), env_require_provider_keys/env_require_key
#   (envcheck.sh), canonical_env_template/write_env_example (envexample.sh)
#   — sourced here so the phase is self-contained offline; double-sourcing
#   is harmless (definitions only).
# Out of bounds: bin/lib/envcheck.sh and bin/lib/providerkeys.sh contracts
#   (#125/#126's seams — the phase is their consumer); refusal wording and
#   fail-closed behaviour (ADR-0002/0006 — the phase moves call sites, never
#   policy); every other installer section; the shipped-files manifest.

# bash 5.2 patsub_replacement opt-out (the slices' standing preamble).
if shopt -u patsub_replacement 2>/dev/null; then :; fi

KEYGATE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$KEYGATE_DIR/providerkeys.sh" || return 1  # pk_parse/pk_model_ref/pk_prev_model_ref/pk_stale_env
source "$KEYGATE_DIR/envcheck.sh" || return 1      # env_require_provider_keys/env_require_key
source "$KEYGATE_DIR/envexample.sh" || return 1    # canonical_env_template/write_env_example

phase_key_gate() {
# --- .env gate (docs/specs/install-refactor.md §6) -------------------------------
# .sandcastle/.env is the single key source: write-once, 0600 every run,
# gitignored, values never echoed. Validated BEFORE anything else is written
# or checked; --yes does not bypass it. (On a fresh repo this creates the
# template, then validation fails — nothing else is provisioned until the
# key(s) are pasted in.)
ENV_DIR="$REPO/.sandcastle"
ENV_FILE="$ENV_DIR/.env"
ENV_EXAMPLE="$ENV_DIR/.env.example"
[[ -d "$ENV_DIR" ]] || mkdir -p "$ENV_DIR"

# The parse needs jq (the provider precondition) and node (the JSON walk):
# both die with their tool-missing wording here, before the gate leans on
# them. docker stays checked after the key gate (a bad key never pays for a
# daemon probe).
have jq       || die "jq not found — brew install jq"
have node     || die "node not found — install it (brew install node or https://nodejs.org), then re-run."

# What the copied providers declare (issues #90+#91): ONE owner reads it
# (bin/lib/providerkeys.sh) — EVERY provider, no allowlist: the sandbox's
# models.json becomes the host's provider set verbatim. The key gate, the
# canonical env template and both launcher renders draw their names from
# PK_REQUIRED below. GreenPT is no longer required — any non-empty provider
# set is valid; GH_TOKEN stays demanded separately (the one name exempt
# from derivation).
MODELS_SRC="$HOME/.pi/agent/models.json"
[[ -f "$MODELS_SRC" ]] || die "Host pi config not found at $MODELS_SRC — create it (pi's provider config) or restore it, then re-run."
jq -e '.providers | type == "object" and length > 0' "$MODELS_SRC" >/dev/null 2>&1 \
  || die "No providers in $MODELS_SRC — the sandbox copies your provider set verbatim; add at least one provider, then re-run."
pk_parse "$MODELS_SRC" \
  || die "provider parse failed on $MODELS_SRC (unreadable or not JSON) — fix the JSON, then re-run."
# Violations render as ONE refusal (#91, wording module-owned since #125):
# pk_parse emits the complete per-kind blocks in PK_REFUSAL_TEXT — values are
# never echoed, fix hints derive the canonical name per provider. The
# installer's part is the policy statement (the header) and the die.
if [[ -n "$PK_REFUSAL_TEXT" ]]; then
  die "models.json credential violations — refusing to continue. Steps: 1) fix the violations listed below in ~/.pi/agent/models.json; 2) re-run bin/init-repo.sh:$PK_REFUSAL_TEXT"
fi
# Soft shapes are reported, not refused (#91): PK_NOTES carries one line per
# keyless / no-credential provider (module-owned wording, #125) — the
# installer prints each via its own info channel (pk_report precedent).
while IFS= read -r PK_NOTE; do
  [[ -n "$PK_NOTE" ]] || continue
  info "$PK_NOTE"
done <<< "$PK_NOTES"
# Per-provider endpoint summary (installer chatter; the full run report is
# #93). The DECLARED reference name is what the .env template and guards
# use — jq stays installer-only, the names come from the parse above.
while IFS=$'\t' read -r PK_P PK_URL PK_REF; do
  [[ -n "$PK_P" ]] || continue
  case "$PK_REF" in
    "")                 info "provider '$PK_P': $PK_URL (no credential declared)" ;;
    "no key required")  info "provider '$PK_P': $PK_URL (keyless)" ;;
    *)                  info "provider '$PK_P': $PK_URL (key arrives via env var $PK_REF at request time)" ;;
  esac
done < <(jq -r '.providers | to_entries[] | [.key, (.value.baseUrl // ""), (.value.apiKey // "")] | @tsv' "$MODELS_SRC")

# Model reference (spec §4.4, #92): resolved ONCE against the copied set —
# qualified provider/id, exact-remainder validated — then baked into both
# launchers; nothing computes a prefix at run time. pi will not catch a bad
# reference (measured: it warns and sends the request anyway), so this
# validation is the only guard. The default stays a named choice but is
# validated: a repo whose copied set lacks it (or declares it twice) must
# pass --model. Thinking levels come only from --thinking; a level-shaped
# tail in the reference is refused with that remedy spelled out.
pk_model_ref "$MODELS_SRC" "$MODEL" \
  || die "Model reference refused — $PK_MODEL_ERR
  pi will not catch a bad reference (it warns and sends the request anyway), so this validation is the only guard.
  Pass --model <provider/id> (or a bare id unique to one copied provider); thinking levels come from --thinking.
  Steps: 1) read the refusal above ($PK_MODEL_ERR names the problem); 2) re-run bin/init-repo.sh with the corrected --model."
MODEL_REF="$PK_MODEL_REF"
info "model reference: $MODEL_REF (thinking: $THINKING — always the separate flag)."

# Removed-provider guard (#93): a re-run whose default model would silently
# rebind. The previous provisioning baked its qualified reference into
# .sandcastle/tui.mts; if its provider is no longer in the copied set, a
# re-run WITHOUT an explicit --model must stop BEFORE provisioning — pi
# will not catch a bad reference, and a bare default that still resolves
# would quietly re-point the launchers at a different provider. An explicit
# --model is a deliberate re-choice: pk_model_ref validates it (and refuses
# a reference through a removed provider on its own). The previous count is
# never invented: no baked reference (first run, pre-#92 repo, hand-edited
# file) means no guard.
PREV_MODEL_REF="$(pk_prev_model_ref "$REPO/.sandcastle/tui.mts")"
if [[ -n "$PREV_MODEL_REF" && "$PREV_MODEL_REF" == */* && "$MODEL_EXPLICIT" -eq 0 ]]; then
  PREV_PROVIDER="${PREV_MODEL_REF%%/*}"
  if ! jq -e --arg p "$PREV_PROVIDER" '.providers | type == "object" and has($p)' "$MODELS_SRC" >/dev/null 2>&1; then
    die "Model reference '$PREV_MODEL_REF' resolves through provider '$PREV_PROVIDER', which the copied set no longer has — copied providers and ids: $(jq -r '[.providers | to_entries[] | .key + ": " + ([.value.models[]?.id] | join(", "))] | join("; ")' "$MODELS_SRC").
  A re-run must not silently rebind the launchers to a different provider.
  Steps: 1) pass --model <provider/id> to choose the provider explicitly; 2) re-run bin/init-repo.sh."
  fi
fi

# Stale provider keys (#93): a key the previous models.json required but the
# current copied set no longer does. Reported and LEFT — .env is write-once
# (user-pasted) and is never written to; the canonical .env.example rewrite
# already drops a removed provider's block. The baseline is the models.json
# the previous run left on disk; a hand-copied file is a valid baseline
# (best-effort read: an odd one simply reports nothing).
if pk_stale_env "$ENV_FILE" "$PK_REQUIRED_LIST" "$REPO/.sandcastle/models.json"; then
  for SK in $PK_STALE_KEYS; do
    warn "$SK is still in $ENV_FILE but no copied provider declares it (the previous models.json required it) — left as-is; remove the line if the provider is gone for good."
  done
fi

# Canonical template — committed as .env.example (no secrets), rewritten
# idempotently every run EXCEPT the issue-tracker block below the marker:
# that block is user-owned (the custom-tracker setup doc directs edits
# there) and survives re-runs (#37; bin/lib/envexample.sh). .env is created
# from it ONCE; never overwritten. The required-name lines come from the
# parse owner above (#90/#91) — one comment line + one var line per copied
# provider's declared reference, above the GH_TOKEN anchor.
ENV_TEMPLATE="$(canonical_env_template "$PK_REQUIRED_LIST")"

if [[ -f "$ENV_FILE" ]]; then
  info "$ENV_FILE already exists — leaving it untouched (write-once)."
else
  printf '%s\n' "$ENV_TEMPLATE" > "$ENV_FILE"
  info "wrote $ENV_FILE from the canonical template — paste your key(s) there."
fi
chmod 600 "$ENV_FILE"
# .env.example (no secrets): canonical rewrite per spec §6, except the
# issue-tracker block below the marker — user-owned, preserved across
# re-runs (#37). Canonical header changes still propagate on every run.
ENV_EXAMPLE_STATUS="$(write_env_example "$ENV_EXAMPLE" "$ENV_TEMPLATE")"
case "$ENV_EXAMPLE_STATUS" in
  preserved)  info "kept your issue-tracker block in $ENV_EXAMPLE (user-owned — survives installer re-runs)" ;;
  normalized) info "upgraded $ENV_EXAMPLE to the issue-tracker-block format (canonical template enforced)" ;;
  *)          info "$ENV_EXAMPLE written from the canonical template (issue-tracker block is user-owned and survives re-runs)" ;;
esac
touch "$ENV_DIR/.gitignore"
grep -q '^\.env$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.env' >> "$ENV_DIR/.gitignore"
grep -q '^pi-sessions/$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'pi-sessions/' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash-afk' >> "$ENV_DIR/.gitignore"
# pi-state freshness gate (#153): the manifests of what the last build saw
# (host pi version + the baked packages' versions). Machine-local build state
# — regenerated on the next forced rebuild — never a git object.
grep -q '^\.pi-state$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.pi-state' >> "$ENV_DIR/.gitignore"
grep -q '^\.pi-state-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.pi-state-afk' >> "$ENV_DIR/.gitignore"
# Staged config is re-copied from the host config every run (ADR-0007) — never a
# git object. (Old provisions tracked models.json/advisor.json; the untrack
# migration in bin/lib/modelsfile.sh + bin/lib/interactiveslice.sh removes them
# from the index while keeping the working-tree copies — this keeps them ignored.)
grep -q '^models\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'models.json' >> "$ENV_DIR/.gitignore"
grep -q '^advisor\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'advisor.json' >> "$ENV_DIR/.gitignore"
# Git credential (ADR-0012): the sandbox's git credential is the fine-grained
# PAT (GH_TOKEN) over HTTPS — baked into the images (Dockerfile[.afk], system
# gitconfig), nothing generated per-run, so no ssh/ line is emitted here. A
# pre-ADR-0012 provision's own .gitignore already carries one; the emitter
# never deletes, so those repos keep ignoring their legacy leftovers.

# Validation matrix (spec §6, #24+#91): required = every key the copied
# providers declare (canonical-validated names from the parse owner) +
# GH_TOKEN — every provisioning ships the AFK slice, so GH_TOKEN is always
# demanded (spec: the one name not derived from a provider). Missing, empty,
# or PASTE_* placeholder values all fail — classified AFTER quote stripping
# and trimming (bin/lib/envcheck.sh, #39 M8): a quoted placeholder like
# KEY="PASTE_…" used to slip through and reach the API as a literal key
# once quotes were stripped downstream. ALL provider keys are refused in
# ONE message (#91): one line per key + the file to edit; values are never
# echoed — only key names. --yes never bypasses this gate: provisioning
# stops before any provisioning step until every declared key is real.
env_require_provider_keys "$ENV_FILE" $PK_REQUIRED_LIST
env_require_key "$ENV_FILE" GH_TOKEN
kg_gh_token_posture "$ENV_FILE"
info "key check OK: $ENV_FILE has all required keys (values not shown)."
}

# kg_gh_token_shape VALUE → a bare classification of a GitHub token's SCOPE
# CLASS from its prefix, never the value (ADR-0008 §5).
#
#   fine-grained          github_pat_*  — scoped to the repos + permissions you
#                                         ticked on the token page. The only kind
#                                         that is repo-scoped.
#   classic-personal      ghp_*         — every repo, every scope on the account.
#   classic-oauth         gho_*         — gh CLI's own login token: acts as YOU
#                                         across every repo you can reach.
#   classic-user-server   ghu_*/ghs_*   — also account-wide.
#   unknown               anything else — installation/app tokens, or a typo.
#
# gho_ is what `gh auth login` leaves behind, so it is the shape a careful user
# ends up with by accident. It is the widest credential in the sandbox: since
# ADR-0012 the fine-grained PAT (the token this gate demands) is scoped to THIS
# repo by the token page, while an OAuth token can rename everything you own.
kg_gh_token_shape() {
  case "$1" in
    github_pat_*)     echo fine-grained ;;
    ghp_*)            echo classic-personal ;;
    gho_*)            echo classic-oauth ;;
    ghu_*|ghs_*)      echo classic-user-server ;;
    *)                echo unknown ;;
  esac
}

# kg_gh_token_posture ENV_FILE — report the scope class and, when the token is
# account-wide, say exactly why that undercuts the sandbox's whole credential
# model and how to fix it. A warning, not a refusal: a working token must never
# block provisioning, and GitHub may add prefixes we cannot know. The point is
# that nobody should end up with a wide token in the sandbox without having been
# told. Since ADR-0012 the PAT is the sandbox's ONLY credential — git over
# HTTPS (Contents: write) and the GitHub API (Issues: write) both ride it — so
# an account-wide token hands the sandbox every repo you can reach.
kg_gh_token_posture() {
  local f="$1" raw v shape
  raw="$(grep -E '^GH_TOKEN=' "$f" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  [[ -n "$raw" ]] || return 0
  v="$(normalize_env_value "$raw")"
  shape="$(kg_gh_token_shape "$v")"
  case "$shape" in
    fine-grained)
      info "GH_TOKEN is a fine-grained PAT — the only repo-scoped KIND (ADR-0008 §5). The"
      info "  prefix cannot show which repositories it was scoped to, so confirm the selection"
      info "  lists only this repo: https://github.com/settings/personal-access-tokens (#140)" ;;
    classic-oauth|classic-personal|classic-user-server)
      warn "GH_TOKEN is an ACCOUNT-WIDE $shape token — the sandbox's ONLY credential."
      warn "  It can act as you on every repo you can reach: push, rename, delete."
      warn "  Fix: https://github.com/settings/personal-access-tokens/new → only this repo,"
      warn "  Issues: Read and write + Contents: Read and write (git push) + Actions:"
      warn "  Read-only (workflow runs); paste it into .sandcastle/.env as GH_TOKEN."
      warn "  (A gho_ token is normally gh CLI's own login — replacing the .env copy does not"
      warn "  affect gh on your host.)" ;;
    *)
      warn "  GH_TOKEN has an unrecognized prefix — cannot tell its scope. Fine-grained PATs"
      warn "  start with github_pat_; see https://github.com/settings/personal-access-tokens/new" ;;
  esac
}
