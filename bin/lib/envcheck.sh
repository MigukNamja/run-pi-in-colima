# envcheck.sh — the key gate (issues #39 M8+M9, #56), extracted so tests can
# exercise them offline: test/envcheck.test.mjs. Sourced by bin/init-repo.sh
# (installer gate) and shipped to provisioned repos as bin/lib/envcheck.sh for
# the launcher preflights — bin/afk.sh today, bin/tui.sh joins in #57.
# One rule, three thin adapters: the classification, the canonical refusal and
# the env-var-reference parse live ONLY here, so the entry points cannot drift:
#   - placeholder detection applies AFTER quote stripping and whitespace
#     trimming: `KEY="PASTE_…"` (or single-quoted / padded / quoted-empty /
#     whitespace-only) is rejected at the gate instead of reaching the API as
#     a literal key once quotes are stripped downstream; an unbalanced quote
#     is left in the value verbatim by stripping, so any value still carrying
#     a quote character after normalization is its own refusal class (#112);
#   - the .env 0600 + existence rule is module-owned too and FAIL-CLOSED in
#     the launchers (#126, promoting #114's warn-only parity): the installer
#     applies the SAME rule by repair (chmod 600 every run — it owns the
#     write-once file), the launchers never edit .env, so they refuse —
#     env_check_permissions, one wording per failure class;
#   - env_require_key dies on any classification problem with the single
#     canonical message — key name, reason, fix. Values are never echoed —
#     only key NAMES and a classification token;
#   - env_assert_key_agreement is the launcher-time guard that the sandbox
#     models.json and the baked key names still agree (#126, subsuming the
#     hand-copied launcher blocks: #113/#124's empty-string refusal, the
#     !command/literal shape checks and the three-way equality). The keyless
#     sentinel constant (ENV_KEYLESS_SENTINEL) lives here; the parse owner
#     (providerkeys.sh) sources it from this module.
#   - env_var_ref_name prints the referenced variable name iff the value is a
#     "$VAR"/"${VAR}" reference, else fails (shared by the installer's models
#     check and the AFK launcher's baked-models check, #39 M9).
#   - env_require_launcher_keys is the launcher-scoped required-key gate
#     (issue #219, D3+D5): a launcher whose sandbox needs a key BEYOND the
#     copied provider keys + GH_TOKEN declares it at its own call site and
#     gets env_require_key's canonical classify-and-refuse unchanged. The
#     classification stays module-owned — the launcher only declares WHICH
#     keys it requires, so the requirement itself is visible, greppable and
#     testable at the call site while the wording cannot drift. Launcher-
#     scoped by construction: a launcher that never calls this never learns
#     the key name (bin/afk.sh declares nothing for TAILSCALE_AUTHKEY).
# Key names passed here are validated elsewhere as [A-Za-z_][A-Za-z0-9_]*,
# so they are safe inside the grep -E pattern below.

# normalize_env_value VALUE
#   Trims whitespace, strips ONE surrounding pair of matching double or
#   single quotes (only when both ends agree — an unbalanced quote is left
#   alone), then trims again. Prints the normalized value.
normalize_env_value() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"   # ltrim
  v="${v%"${v##*[![:space:]]}"}"   # rtrim
  if [[ ${#v} -ge 2 ]]; then
    case "$v" in
      '"'*'"') v="${v#\"}"; v="${v%\"}" ;;
      "'"*"'") v="${v#\'}"; v="${v%\'}" ;;
    esac
  fi
  v="${v#"${v%%[![:space:]]*}"}"   # trim what the quotes were hiding
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

# env_secret_problem FILE KEY
#   Classifies KEY's value in FILE (last `KEY=` line wins). Prints exactly
#   one token: "missing" (no line, empty, or empty after normalization),
#   "placeholder" (starts with PASTE_ after normalization), "quoted" (still
#   carries a quote character after normalization — an unbalanced quote is
#   left in the value verbatim by quote stripping (#112) and would reach the
#   API as part of the key), or "ok".
env_secret_problem() {
  local raw norm
  # The || true covers the no-matching-line case (older .env predating a
  # template key) — under pipefail it would otherwise kill the caller.
  raw="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  norm="$(normalize_env_value "$raw")"
  if [[ -z "$norm" ]]; then
    printf 'missing'
  elif [[ "$norm" == PASTE_* ]]; then
    printf 'placeholder'
  elif [[ "$norm" == *[\"\']* ]]; then
    printf 'quoted'
  else
    printf 'ok'
  fi
}

# env_die MESSAGE
#   The key gate's own refusal renderer: plain "ERROR: " prefix on stderr,
#   exit 1. Deliberately NOT the host's die(): the refusal must be
#   byte-identical in every sourcing context (installer gate, AFK launcher,
#   interactive launcher), so the module owns the rendering and neither
#   overrides a host die() nor defers to one.
env_die() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

# ENV_KEYLESS_SENTINEL — the keyless sentinel constant's home (#126). pi's
# documented dummy literal for providers that need no credential: copied
# verbatim, never counted as a key. The parse owner (providerkeys.sh) sources
# this module and keeps its PK_KEYLESS_SENTINEL alias pointing here, so the
# literal exists exactly once. No other constant moves.
ENV_KEYLESS_SENTINEL="no key required"

# env_check_permissions ENVFILE
#   The .env permission rule's fail-closed launcher check (#126, promoting
#   #114's warn-only env_warn_perms, now deleted): refuse unless ENVFILE
#   exists and is mode 0600. One canonical message per failure class (absent /
#   wrong mode); the fix is one chmod or a copy of the example. The installer
#   applies the SAME rule by repair — chmod 600 every run (it owns the
#   write-once file); the launchers never edit .env, so they refuse instead of
#   repairing. Hygiene was promoted to the gate: a group/other-readable file
#   holding real keys must stop the launch, not merely nag.
env_check_permissions() {
  if [[ ! -f "$1" ]]; then
    env_die "$1 missing — copy .sandcastle/.env.example, paste the keys (0600, gitignored), then re-run."
  fi
  local mode
  mode="$(stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null)" \
    || env_die "cannot stat $1 — refusing."
  [[ "$mode" == 600 ]] \
    || env_die "$1 is not 0600 — chmod 600 $1, then re-run. (The file holds real keys; only you may read it.)"
}

# env_require_key ENVF KEY
#   The key gate's classify-and-refuse front door (issue #56): classify KEY's
#   value in ENVF via env_secret_problem; on any classification problem die
#   with the single canonical message — it names the key, states the reason
#   and states the fix, and never echoes the value. Returns 0 (silently) iff
#   the key is ok. The wording exists only here; the adapters stay thin.
env_require_key() {
  local problem
  problem="$(env_secret_problem "$1" "$2")"
  case "$problem" in
    ok)          return 0 ;;
    missing)     env_die "$2 is missing from $1 — edit $1 (0600, gitignored) and paste the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    placeholder) env_die "$2 in $1 is a placeholder — replace it with the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    quoted)      env_die "$2 in $1 still carries a quote character after quote stripping — an unbalanced quote is left in the value verbatim and reaches the API as part of the key. Paste the real key after $2= unquoted, then re-run." ;;
    *)           env_die "key gate: unknown classification '$problem' for $2 in $1 — refusing." ;;
  esac
}

# env_require_provider_keys ENVFILE NAME...
#   The copied-providers key gate (#91): ALL of the providers' keys are
#   checked up front and refused in ONE message — one line per key plus the
#   file to edit — instead of dying on the first miss. Values are never
#   echoed; only key names. GH_TOKEN is deliberately NOT passed here: the
#   AFK slice's token keeps its own canonical env_require_key refusal
#   (byte-identical since #56 — the one name exempt from derivation).
#   --yes never bypasses this gate (spec: provisioning stops before any
#   provisioning step until every declared key is real).
env_require_provider_keys() {
  local envf="$1"; shift
  local k problem n=0 lines=""
  for k in "$@"; do
    problem="$(env_secret_problem "$envf" "$k")"
    case "$problem" in
      ok)          : ;;
      missing)     lines+="  $k is missing from $envf — paste the real key after $k= unquoted (0600, gitignored)."$'\n'; n=$((n+1)) ;;
      placeholder) lines+="  $k in $envf is a placeholder — replace it with the real key after $k= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too)."$'\n'; n=$((n+1)) ;;
      quoted)      lines+="  $k in $envf still carries a quote character after quote stripping (unbalanced quote) — paste the real key after $k= unquoted."$'\n'; n=$((n+1)) ;;
      *)           lines+="  key gate: unknown classification '$problem' for $k in $envf — refusing."$'\n'; n=$((n+1)) ;;
    esac
  done
  if [[ "$n" -eq 0 ]]; then
    return 0
  fi
  env_die "$n provider key(s) missing or placeholder in $envf — every key the copied providers declare must be real before continuing:
$lines""edit $envf (0600, gitignored), paste one real key per line above, then re-run."
}

# env_require_launcher_keys ENVFILE KEY...
#   The launcher-scoped required-key gate (issue #219, D3+D5): each KEY is
#   required by THIS launcher and nothing else — bin/tui.sh declares
#   TAILSCALE_AUTHKEY (its sandbox joins the tailnet); bin/afk.sh declares
#   none. The refusal is env_require_key's canonical wording unchanged —
#   module-owned classification + message, launcher only names the key — and
#   every refusal fires before any image build (the launchers call this from
#   their preflight block). Values are never echoed.
env_require_launcher_keys() {
  local envf="$1"; shift
  local k
  for k in "$@"; do
    env_require_key "$envf" "$k"
  done
}

# env_assert_key_agreement MODELS_JSON BAKED_NAME...
#   The launcher-time guard that the sandbox models.json and this launcher
#   still agree (#126, single-sourcing the three hand-copied launcher checks:
#   #113/#124's empty-string pre-build refusal, the !command/literal shape
#   checks and the spec §4.3 three-way equality). EVERY provider's apiKey
#   must be absent (no credential declared — #91 soft shape), the keyless
#   sentinel, or an env-var reference naming a baked name (env_var_ref_name —
#   one owner); anything else refuses naming the provider and the reason-
#   class, the value never echoed (buckets collect ALL offenders first —
#   empty-string wins over set mismatch, so the precise class is never
#   starved into the misleading refs message). The DECLARED name set must
#   equal the baked set — a mismatch names both lists, remedy re-run
#   bin/init-repo.sh. A missing/unparseable models.json and a missing node
#   refuse explicitly (fail-closed, no silent pass). Node-inline JSON walk;
#   classification stays here (NUL-framed wire, the parse owner's shape).
env_assert_key_agreement() {
  local models="$1"; shift
  local wiref rc=0 empties="" commands="" literals="" declared=""
  local refname="" declared_sorted="" expected="" name flag raw
  command -v node >/dev/null 2>&1 \
    || env_die "node not found — the launcher cannot verify $models against the baked key names; install node (https://nodejs.org), then re-run."
  [[ -f "$models" ]] \
    || env_die "$models missing — run bin/init-repo.sh to provision (models.json, the guards and both launchers must agree), then re-run."
  # node walks the JSON and writes a NUL-framed wire (name\0flag\0value\0 per
  # provider; command substitution would strip the NULs — the parse owner
  # rides a temp file for the same reason). Exit 3 = malformed: node's one-
  # line stderr note lands on the launcher's stderr, then the explicit
  # refusal below — fail-closed, never a silent pass.
  wiref="$(mktemp "${TMPDIR:-/tmp}/envagree.XXXXXX")" || env_die "cannot create a temp file — refusing."
  if ! MODELS_FILE="$models" WIRE_OUT="$wiref" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.MODELS_FILE, "utf8")); }
    catch { process.stderr.write("envcheck: cannot parse " + process.env.MODELS_FILE + " as JSON\n"); process.exit(3); }
    const provs = doc && typeof doc === "object" && doc.providers
      && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? doc.providers : null;
    if (!provs) { process.stderr.write("envcheck: no providers object in " + process.env.MODELS_FILE + "\n"); process.exit(3); }
    let out = "";
    for (const [name, p] of Object.entries(provs)) {
      const raw = p && typeof p === "object" && Object.prototype.hasOwnProperty.call(p, "apiKey")
        ? p.apiKey : undefined;
      out += name + "\0" + (raw === undefined ? "a" : typeof raw === "string" ? "s" : "o") + "\0"
        + (typeof raw === "string" ? raw : "") + "\0";
    }
    fs.writeFileSync(process.env.WIRE_OUT, out);
  '; then
    rm -f "$wiref"
    env_die "cannot read $models as a providers file — run bin/init-repo.sh to re-provision, then re-run."
  fi
  while IFS= read -r -d '' name && IFS= read -r -d '' flag && IFS= read -r -d '' raw; do
    case "$flag" in
      a) : ;;                                   # no apiKey field — #91 soft shape
      o) empties+="${empties:+, }$name" ;;      # non-string — the empty_credential class (parse-owner parity)
      s)
        if [[ "$raw" == "$ENV_KEYLESS_SENTINEL" ]]; then :   # keyless sentinel — copied verbatim
        elif refname="$(env_var_ref_name "$raw")" && [[ -n "$refname" ]]; then
          declared+="$refname "
        elif [[ -z "$raw" ]]; then
          empties+="${empties:+, }$name"          # the #113 class — pi rejects the whole file
        elif [[ "$raw" == '!'* ]]; then
          commands+="${commands:+, }$name"        # would run per request inside the sandbox
        else
          literals+="${literals:+, }$name"        # literal key — never baked, never copied
        fi ;;
    esac
  done < "$wiref"
  rm -f "$wiref"
  if [[ -n "$empties" ]]; then
    env_die "$models has an empty-string apiKey (provider(s): $empties) — pi rejects the entire file at run start ('invalid_state — zero models'), so this launcher refuses it before any image build. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in .sandcastle/.env) or remove the field, then re-run."
  fi
  if [[ -n "$commands" ]]; then
    env_die "$models has a !command credential (provider(s): $commands) — a command credential would run per request inside the sandbox, where no host secret belongs. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in .sandcastle/.env), then re-run."
  fi
  if [[ -n "$literals" ]]; then
    env_die "$models has a provider credential that is neither an env-var reference nor the keyless sentinel (provider(s): $literals) — literal keys and !commands must never be baked or copied. Fix ~/.pi/agent/models.json (re-run bin/init-repo.sh), then re-run."
  fi
  declared_sorted="$(printf '%s' "$declared" | tr ' ' '\n' | sed '/^$/d' | sort | tr '\n' ' ')"
  declared_sorted="${declared_sorted% }"
  expected="$(printf '%s\n' "$@" | sort | tr '\n' ' ')"; expected="${expected% }"
  if [[ "$declared_sorted" != "$expected" ]]; then
    env_die "$models declares key refs [$declared_sorted] but this launcher was built for [$expected] — re-run bin/init-repo.sh (models.json, the guards and both launchers must agree)."
  fi
}

# env_var_ref_name VALUE
#   Prints the referenced variable's name iff VALUE is an env-var reference
#   ("$VAR" or "${VAR}", name = [A-Za-z_][A-Za-z0-9_]*); fails (status 1, no
#   output) for everything else — literal keys, bare names, "${}", "".
#   Same shape + extraction as the regex+sed pair it replaces (the installer's
#   models check + the AFK launcher's baked-models check, #39 M9) — the
#   optional braces are lax exactly as before, so every existing verdict
#   holds: "${VAR" and "$VAR}" still yield VAR.
env_var_ref_name() {
  local v="$1" re
  # bash 3.2-safe: keep the regex in a variable (unquoted expansions in
  # [[ =~ ]] are not split).
  re='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  [[ "$v" =~ $re ]] || return 1
  printf '%s' "$v" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/'
}
