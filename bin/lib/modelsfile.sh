# modelsfile.sh — the installer's models-file phase (slice ④ of the installer
# split, #130; the shape proofs were slices ①–③, bin/lib/afkslice.sh,
# bin/lib/interactiveslice.sh, bin/lib/launchers.sh). Installer-PRIVATE:
# never shipped to provisioned repos, never in the manifest. Sourced by
# bin/init-repo.sh alone.
#
# phase_models_file
#   One entry function, explicit args in: none — the phase's inputs are the
#   config globals (below). Pure string work on JSON: pk_translate is a node
#   one-shot, pk_report a cmp/comm — no docker, no npm registry, no network.
#   Config globals in: MODELS_SRC (the host ~/.pi/agent/models.json path;
#   the host-side parse + key gate already classified it clean — the caller
#   does that before provisioning).
#   Globals OUT — both MUST be global (documented in the body; #96/#109):
#     MODELS_FILE (.sandcastle/models.json) — the AFK image-hash computation
#       and the interactive image-hash inputs read it after the phase
#       returns;
#     MODELS_BUILD_INVALIDATED — the --skip-build branch reads it after the
#       phase returns: an invalidated image build must reach that warning
#       (#93 routes the re-provisioning report's verdict through it). It
#       answers ONLY "must the image be rebuilt" — whether the generated
#       file is written is the report's PK_REPORT_WRITE verdict, a different
#       question (a first run writes the file yet invalidates no existing
#       image).
#   Orchestration (verbatim from the installer section it replaces):
#     pk_translate (loopback translation, host component only; pure string
#       classification — the installer never dials a provider) → the jq
#       {providers} re-pick → per-provider info/warn notes
#       (PK_TRANSLATED / PK_LINKLOCAL) → the clean-classification re-parse
#       of the copy → pk_report → write-or-discard per PK_REPORT_WRITE
#       (only `unchanged` discards; `first` MUST write — it has no baseline
#       to preserve) → atomic replace (mv, never cp) → the BUILD verdict on
#       its own flag (PK_REPORT_CHANGED → MODELS_BUILD_INVALIDATED) → the
#       legacy greenpt-models.json migration (#96's rename).
#   The re-parse idiom rides the settled #125 interface (PK_REFUSAL_TEXT —
#   never the internal violations TSV), subshell-protected so pk_parse's
#   buckets stay away from the caller's, the same protection pk_report
#   relies on (#93); the || fallback drives the assignment as a condition
#   so set -e cannot kill the run mid-gate — an unparseable copy still dies
#   even though PK_REFUSAL_TEXT is then empty (fail closed).
#   Verdict buckets set: MODELS_FILE, MODELS_BUILD_INVALIDATED (above);
#     everything else is pk_translate's / pk_report's own contract
#     (providerkeys.sh).
#   Dies on refusal (host die()): pk_translate failure, jq extraction
#     failure, the copy failing the credential gate, pk_report failure —
#     every death removes the pending copy first.
#
# Dependencies: pk_translate/pk_parse/pk_report (providerkeys.sh),
#   secret_literal_in (secretgate.sh) — sourced here so the phase is
#   self-contained offline; double-sourcing is harmless (definitions only).
# Out of bounds: bin/lib/providerkeys.sh's contracts (#125's seam — the
#   phase is their consumer); every other installer section; the
#   shipped-files manifest.

# bash 5.2 patsub_replacement opt-out (the slices' standing preamble).
if shopt -u patsub_replacement 2>/dev/null; then :; fi

MODELSFILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$MODELSFILE_DIR/providerkeys.sh" || return 1  # pk_translate/pk_parse/pk_report
source "$MODELSFILE_DIR/secretgate.sh" || return 1    # secret_literal_in

phase_models_file() {
# MODELS_BUILD_INVALIDATED must be GLOBAL (as MODELS_CHANGED was before it:
# d2531d3 mistakenly added it to the local list and 182999a fixed that): the
# --skip-build branch below reads it after this function returns — an
# invalidated image build must reach that warning (#93 routes the
# re-provisioning report's verdict through it). Renamed (#96) so the name
# cannot invite the write decision: this flag answers ONLY "must the image
# be rebuilt" — whether the generated file is written is the report's
# PK_REPORT_WRITE verdict, a different question (a first run writes the
# file yet invalidates no existing image).
# MODELS_FILE must be GLOBAL for the same reason (#109): the AFK image-hash
# computation and the interactive image-hash inputs read it after this
# function returns — a local copy aborted every run with an unbound
# variable the moment the generate-models step returned (after the file was
# written, before the interactive build and both smoke tests ran).
local P_TR P_LL_NAME P_LL_ADDR RR_LINE
MODELS_FILE=".sandcastle/models.json"
MODELS_BUILD_INVALIDATED=0
# Copy-all (#91): every provider the host has, verbatim — the parse owner
# (pk_parse) already validated the credentials; the ONE permitted
# edit is the loopback translation (pk_translate: host component only,
# scheme/port/path preserved). Translation is pure string classification —
# the installer never dials a provider. jq re-picks {providers} exactly as
# before (other top-level fields were never copied).
pk_translate "$MODELS_SRC" "$MODELS_FILE.new" \
  || { rm -f "$MODELS_FILE.new"; die "provider translation failed on $MODELS_SRC (unreadable or not JSON)"; }
jq '{providers: .providers}' "$MODELS_FILE.new" > "$MODELS_FILE.new.picked" \
  || { rm -f "$MODELS_FILE.new" "$MODELS_FILE.new.picked"; die "models.json extraction failed — $MODELS_SRC lost its providers object?"; }
mv "$MODELS_FILE.new.picked" "$MODELS_FILE.new"
# Translated providers get one note line naming the two things their host
# service must do; link-local addresses cannot be translated — warn and
# continue, never refuse.
for P_TR in $PK_TRANSLATED; do
  info "provider '$P_TR': loopback address translated to host.docker.internal — its host service must (1) bind where the container can reach it and (2) accept host.docker.internal (README, Host prerequisites)."
done
while IFS=$'\t' read -r P_LL_NAME P_LL_ADDR; do
  [[ -n "$P_LL_NAME" ]] || continue
  warn "provider '$P_LL_NAME' uses the link-local address $P_LL_ADDR — it cannot be translated; the sandbox will not reach it unless your network routes it."
done <<< "$PK_LINKLOCAL"
# Defense-in-depth, same owner as the host-side parse above: the copy is
# about to be baked, so it must classify clean TOO. pk_translate's contract
# (#91) is "everything except loopback baseUrls passes verbatim", so its
# output must pass the exact pk_parse verdict the source passed: every
# credential an env-var reference, the keyless sentinel, or no credential
# at all. The JSON apiKey-value matcher is deliberately NOT applied here:
# its "[^"]-not-$ shape cannot know the sentinel is legitimate — it flagged
# "no key required" and refused every copy-all run with a keyless provider
# (#95); the AFK smoke test's three-way walk is the precedent. Key-SHAPED
# bytes anywhere in the file (sk-, ghp_, AKIA, …) are still caught by
# secret_literal_in below. The command substitution keeps pk_parse's
# buckets away from the caller's — the same protection pk_report relies on
# (#93) — and the || fallback drives the assignment as a condition so
# set -e cannot kill the run mid-gate; an unparseable copy still dies even
# though PK_REFUSAL_TEXT is then empty (fail closed).
GATE_VIOLS="$( { pk_parse "$MODELS_FILE.new" >/dev/null 2>&1 || echo "__pk_parse_failed__"; printf '%s' "$PK_REFUSAL_TEXT"; } )" \
  || GATE_VIOLS="__pk_parse_failed__"
if secret_literal_in "$MODELS_FILE.new" || [[ -n "$GATE_VIOLS" ]]; then
  rm -f "$MODELS_FILE.new"
  die "Generated models.json failed the credential gate — aborted.
$GATE_VIOLS"
fi
# The re-provisioning report (#93): what happened to the provider set.
# The baseline is the models.json the previous run left on disk, read just
# before it is rewritten (a hand-copied file is a valid baseline; a repo
# that never had one reports a first copy-all run, not a previous count).
# Always prints; collapses to one line when nothing changed; a delta or a
# content change carries the consequence: a changed models.json invalidates
# the image build, and skipping the build leaves the rebuild to the
# launchers.
pk_report "$MODELS_FILE" "$MODELS_FILE.new" \
  || { rm -f "$MODELS_FILE.new"; die "re-provisioning report failed on $MODELS_FILE.new"; }
while IFS= read -r RR_LINE; do
  if [[ -n "$RR_LINE" ]]; then info "$RR_LINE"; fi
done <<< "$PK_REPORT_TEXT"
# Two verdicts, two decisions (#96) — one flag must never mean both. The
# WRITE decision is the report's PK_REPORT_WRITE: only `unchanged` discards
# the pending copy (the baseline on disk is already byte-identical); `first`
# MUST write — it has no baseline to preserve, and deleting the generated
# file would leave the image build without its COPY input.
if [[ "$PK_REPORT_WRITE" == "1" ]]; then
  mv "$MODELS_FILE.new" "$MODELS_FILE"
else
  rm -f "$MODELS_FILE.new"
fi
# The BUILD verdict travels on its own flag: MODELS_BUILD_INVALIDATED
# answers only "must the image be rebuilt" — a first run writes the file
# yet invalidates no existing image (there is none yet).
if [[ "$PK_REPORT_CHANGED" == "1" ]]; then
  MODELS_BUILD_INVALIDATED=1
fi
# Legacy name migration: greenpt-models.json is gone (renamed to models.json,
# spec §3). Interactive-owned — safe to delete; if git-tracked, commit the
# deletion.
if [[ -f .sandcastle/greenpt-models.json ]]; then
  rm -f .sandcastle/greenpt-models.json
  info "removed legacy .sandcastle/greenpt-models.json (renamed to models.json — commit the deletion)"
fi
}
