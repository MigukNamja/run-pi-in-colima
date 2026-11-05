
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

env_secret_problem() {
  local raw norm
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

env_die() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

ENV_KEYLESS_SENTINEL="no key required"

env_proxy_store_dir() {
  printf '%s\n' "${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"
}

env_proxy_store_live() {
  [[ -f "$(env_proxy_store_dir)/providers.json" ]]
}

env_proxy_store_has_keys() {
  local k
  [[ -f "$(env_proxy_store_dir)/provider-keys.env" ]] || return 1
  for k in "$@"; do
    grep -q "^${k}=." "$(env_proxy_store_dir)/provider-keys.env" || return 1
  done
}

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

env_require_launcher_keys() {
  local envf="$1"; shift
  local k
  for k in "$@"; do
    env_require_key "$envf" "$k"
  done
}

env_declared_names() {
  local envf="$1" line trimmed key
  [[ -f "$envf" ]] || return 0
  while IFS= read -r line; do
    trimmed="${line#"${line%%[![:space:]]*}"}"
    trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
    [[ -n "$trimmed" && "$trimmed" != \#* && "$trimmed" == *=* ]] || continue
    key="${trimmed%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in
      [A-Za-z_]*) ;;
      *) continue ;;
    esac
    case "$key" in
      *[!A-Za-z0-9_]*) continue ;;
    esac
    printf '%s\n' "$key"
  done < "$envf"
}

env_forward_empty_names() {
  local envf="$1" name val
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    val="$(env_declared_value "$envf" "$name")" || true
    if [[ -z "$val" ]]; then printf '%s\n' "$name"; fi
  done < <(env_declared_names "$envf")
}

env_forward_supplied() {
  local fwd="$1" name="$2" line val
  [[ -f "$fwd" ]] || return 1
  local mode
  mode=$(stat -c %a "$fwd" 2>/dev/null || stat -f %Lp "$fwd" 2>/dev/null) || return 1
  [[ "$mode" == "600" ]] || return 1
  line="$(grep -E "^${name}=" "$fwd" | head -1)"
  [[ -n "$line" ]] || return 1
  val="$(normalize_env_value "${line#*=}")"
  [[ -n "$val" ]]
}

env_forwardable_names() {
  local mjs="$1" out rc=0
  command -v node >/dev/null 2>&1 \
    || env_die "node not found — the launcher cannot read the forwardable vocabulary from $mjs; install node (https://nodejs.org), then re-run."
  [[ -f "$mjs" ]] \
    || env_die "$mjs missing — the file exports FORWARDABLE_NAMES, the forwardable vocabulary the supply gate enforces; run bin/init-repo.sh to provision it, then re-run."
  out="$(FORWARDS_MJS="$mjs" node --input-type=module -e '
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL(process.env.FORWARDS_MJS).href);
const list = mod.FORWARDABLE_NAMES;
if (!Array.isArray(list) || list.length === 0) process.exit(1);
for (const n of list) {
  if (typeof n !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) process.exit(1);
}
process.stdout.write(list.join(" ") + "\n");
' 2>/dev/null)" || rc=$?
  [[ "$rc" -eq 0 && -n "$out" ]] \
    || env_die "cannot read the forwardable vocabulary from $mjs — FORWARDABLE_NAMES must be a non-empty exported array of NAME-style identifiers. Fix the export in $mjs, or re-run bin/init-repo.sh to re-provision it, then re-run. The gate never skips this check."
  printf '%s\n' "$out"
}

env_check_forward_names() {
  local envf="$1" fwd="$2"; shift 2
  local excluded=" $* "
  local mjs vocab=""
  local name bad=0 lines=""
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if [[ "$excluded" == *" $name "* ]]; then continue; fi
    if env_forward_supplied "$fwd" "$name"; then
      if [[ -z "$vocab" ]]; then
        mjs="$(dirname "$envf")/forwards.mjs"
        vocab="$(env_forwardable_names "$mjs")" || env_die "cannot read the forwardable vocabulary — the detailed reason is printed above; the supply gate never skips this check."
      fi
      if [[ " $vocab " == *" $name "* ]]; then continue; fi
      lines+="  $name is declared in $envf (name-only) and supplied by $fwd, but it is not on the forwardable vocabulary ($vocab) — the runner drops any forward not on the allowlist, so $name would resolve to an empty or ambient value in the container with no error. Add $name to FORWARDABLE_NAMES deliberately in $mjs — or remove both lines."$'\n'
      bad=$((bad+1))
      continue
    fi
    if [[ -f "$fwd" ]] && grep -qE "^${name}=" "$fwd" 2>/dev/null; then
      lines+="  $name is declared in $envf (name-only) but $fwd carries it with an empty value — fill $name=value in $fwd (0600), or remove the name from both files."$'\n'
    else
      lines+="  $name is declared in $envf (name-only) but has no supply path — declare it in $fwd (0600, $name=value, never the value in $envf), or remove the $name= line from $envf. An empty value would silently fill from the ambient host env — the injection channel #337 closes."$'\n'
    fi
    bad=$((bad+1))
  done < <(env_forward_empty_names "$envf")
  if [[ $bad -gt 0 ]]; then
    env_die "credential-proxy gate: $bad declared name(s) in $envf unsupplied or undeliverable:\n$lines"
  fi
}

env_refuse_proxy_valued_nonprovider_entries() {
  local envf="$1" fwd="$2"; shift 2
  local excluded=" $* "
  local mjs vocab=""
  local name val bad=0 lines=""
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if [[ "$excluded" == *" $name "* ]]; then continue; fi
    val="$(env_declared_value "$envf" "$name")" || continue
    [[ -n "$val" ]] || continue
    if [[ -z "$vocab" ]]; then
      mjs="$(dirname "$envf")/forwards.mjs"
      vocab="$(env_forwardable_names "$mjs")" || env_die "cannot read the forwardable vocabulary — the detailed reason is printed above; the valued-line gate never skips this check."
    fi
    lines+="  $name carries a value in $envf — in proxy mode the file holds names only: the ADR-0020 store is the one source of every container-env value, so $fwd (not $envf) must carry $name=value if the name forwards at all. The forwardable vocabulary is: $vocab. Move the value to $fwd (a name not yet listed there also needs a deliberate FORWARDABLE_NAMES change in $mjs) or delete the line from $envf, then re-run."$'\n'
    bad=$((bad+1))
  done < <(env_declared_names "$envf")
  if [[ $bad -gt 0 ]]; then
    env_die "credential-proxy gate: $bad valued non-provider line(s) in $envf — proxy mode is names-only, the ADR-0020 store is the one source of every container-env value:\n$lines"
  fi
}

env_require_forward() {
  local fwd="$1"; shift
  local k mode
  if [[ -f "$fwd" ]]; then
    mode=$(stat -c %a "$fwd" 2>/dev/null || stat -f %Lp "$fwd" 2>/dev/null) || mode=""
    if [[ "$mode" != "600" ]]; then
      env_die "$fwd is not 0600 (got ${mode:-unknown}) — chmod 600 $fwd, then re-run"
    fi
  fi
  for k in "$@"; do
    if env_forward_supplied "$fwd" "$k"; then continue; fi
    if [[ -f "$fwd" ]]; then
      env_die "$k is required for this launch but not supplied by $fwd — add $k=value to $fwd (0600, outside the repo tree), then re-run. The store's $fwd is the one source of the value in proxy mode: if .sandcastle/.env still carries a valued $k= line, move the value to $fwd and leave the name-only $k= line — a valued line in .env refuses the launch (the manifest is names-only)."
    else
      env_die "$k is required for this launch but no forward list exists at $fwd — create it (0600) with $k=value, then re-run. The store's $fwd is the one source of the value in proxy mode: if .sandcastle/.env still carries a valued $k= line, move the value to the new $fwd and leave the name-only $k= line — a valued line in .env refuses the launch (the manifest is names-only)."
    fi
  done
}

env_models_env_ref_names() {
  command -v node >/dev/null 2>&1 || return 1
  [[ -f "$1" ]] || return 1
  MODELS_FILE="$1" ENV_KEYLESS_SENTINEL="$ENV_KEYLESS_SENTINEL" node -e '
    const fs = require("fs");
    let doc;
    try { doc = JSON.parse(fs.readFileSync(process.env.MODELS_FILE, "utf8")); }
    catch { process.exit(1); }
    const provs = doc && typeof doc === "object" && doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers) ? doc.providers : null;
    if (!provs) process.exit(1);
    let out = "";
    for (const p of Object.values(provs)) {
      if (!p || typeof p.apiKey !== "string" || p.apiKey === process.env.ENV_KEYLESS_SENTINEL) continue;
      const m = p.apiKey.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/);
      if (m) out += m[1] + "\n";
    }
    process.stdout.write(out);
  ' 2>/dev/null
}

env_declared_value() {
  local envf="$1" k="$2" line trimmed key val found="" result=""
  [[ -f "$envf" ]] || return 1
  while IFS= read -r line; do
    trimmed="${line#"${line%%[![:space:]]*}"}"
    trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
    [[ -n "$trimmed" && "$trimmed" != \#* && "$trimmed" == *=* ]] || continue
    key="${trimmed%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" == "$k" ]] || continue
    result="$(normalize_env_value "${trimmed#*=}")"
    found=1
  done < "$envf"
  [[ -n "$found" ]] || return 1
  printf '%s' "$result"
}

env_refuse_proxy_provider_env_entries() {
  local envf="$1" models="$2"; shift 2
  local k raw n=0 valued="" declared="" names="" refs="" shape_ok=0
  for k in "$@"; do
    raw="$(env_declared_value "$envf" "$k")" || continue
    names+="${names:+, }$k"
    if [[ -n "$raw" ]]; then
      valued+="${valued:+, }$k"
    else
      declared+="${declared:+, }$k"
    fi
    n=$((n+1))
  done
  if [[ "$n" -eq 0 ]]; then
    if refs="$(env_models_env_ref_names "$models")"; then
      shape_ok=1
      if [[ -n "$refs" ]]; then
        env_die "credential-proxy gate: $models still declares env-var key refs ($(printf '%s' "$refs" | tr '\n' ' ' | sed 's/ $//')) while the credential-proxy store is live — model traffic would route to the direct upstreams with no key resolvable. Run bin/migrate-proxy-stage1.sh (a re-provision re-copies your host config), then re-run."
      fi
    fi
    return 0
  fi
  local detail=""
  if [[ -n "$valued" ]]; then
    detail+="  valued: $valued — the runner injects every $envf name into the container env (docker run -e), so the real key would ship into the sandbox; keys belong in the credential-proxy store (provider-keys.env, 0600, outside the repo) and reach the model only through the per-run sidecar."$'\n'
  fi
  if [[ -n "$declared" ]]; then
    detail+="  empty: $declared — the runner fills a declared name from the ambient host shell env when the file value is empty, so this line re-opens the #334 channel: a shell-exported key would ride into the container."$'\n'
  fi
  if refs="$(env_models_env_ref_names "$models")" && [[ -n "$refs" ]]; then
    env_die "credential-proxy gate: $n provider key line(s) for [$names] in $envf while the store is live and $models still declares env refs — the migration is half-done:
$detail""run bin/migrate-proxy-stage1.sh — it moves the values into the store and rewrites $models to the proxy shape — then re-run."
  fi
  env_die "credential-proxy gate: $n provider key line(s) for [$names] in $envf — in proxy mode the runner must never see these names:
$detail""delete the line(s) from $envf (the store owns the values), or re-run bin/migrate-proxy-stage1.sh (it strips them mechanically), then re-run."
}

env_refuse_proxy_provider_forward_entries() {
  local fwd="$1"; shift
  local k line val n=0 valued="" declared="" names=""
  [[ -f "$fwd" ]] || return 0
  for k in "$@"; do
    line="$(grep -E "^${k}=" "$fwd" | head -1)" || continue
    [[ -n "$line" ]] || continue
    names+="${names:+, }$k"
    val="$(normalize_env_value "${line#*=}")"
    if [[ -n "$val" ]]; then
      valued+="${valued:+, }$k"
    else
      declared+="${declared:+, }$k"
    fi
    n=$((n+1))
  done
  [[ "$n" -eq 0 ]] && return 0
  local detail=""
  if [[ -n "$valued" ]]; then
    detail+="  valued: $valued — the runner would inject the real key into the sandbox env (docker run -e); provider keys never forward (ADR-0020): the per-run sidecar alone holds them via provider-keys.env. Delete the line(s) from $fwd, then re-run."$'\n'
  fi
  if [[ -n "$declared" ]]; then
    detail+="  empty: $declared — an empty forward value refuses anyway, and the name must never sit in the forward list at all. Delete the line(s) from $fwd, then re-run."$'\n'
  fi
  env_die "credential-proxy gate (#343): $n provider key line(s) for [$names] in $fwd — nothing that names a provider key may ride the declared-name forward list:
$detail"
}

env_warn_legacy_provider_keys() {
  local envf="$1"; shift
  local k names="" n=0
  for k in "$@"; do
    env_declared_value "$envf" "$k" >/dev/null || continue
    names+="${names:+, }$k"
    n=$((n+1))
  done
  [[ "$n" -gt 0 ]] || return 0
  ENV_LEGACY_KEY_WARNING="legacy credential mode: $n provider key(s) [$names] ride $envf into the container env (docker run -e) on every launch — keyless-first is bin/migrate-proxy-stage1.sh (values move to the ADR-0020 store, 0600, outside the repo; model traffic routes through the per-run sidecar). Until then an agent in-container can read these keys — the accepted, documented residual (ADR-0020, #334)."
  printf '%s\n' "WARNING: $ENV_LEGACY_KEY_WARNING" >&2
}

env_assert_key_agreement() {
  local models="$1"; shift
  local wiref rc=0 empties="" commands="" literals="" declared=""
  local refname="" declared_sorted="" expected="" name flag raw
  command -v node >/dev/null 2>&1 \
    || env_die "node not found — the launcher cannot verify $models against the baked key names; install node (https://nodejs.org), then re-run."
  [[ -f "$models" ]] \
    || env_die "$models missing — run bin/init-repo.sh to provision (models.json, the guards and both launchers must agree), then re-run."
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
      a) : ;;
      o) empties+="${empties:+, }$name" ;;      # non-string — the empty_credential class (parse-owner parity)
      s)
        if [[ "$raw" == "$ENV_KEYLESS_SENTINEL" ]]; then :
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
  local env_key_dest=".sandcastle/.env (the stage-1 migration then moves it into the store)"
  if env_proxy_store_live; then
    env_key_dest="$(env_proxy_store_dir)/provider-keys.env"
  fi
  if [[ -n "$empties" ]]; then
    env_die "$models has an empty-string apiKey (provider(s): $empties) — pi rejects the entire file at run start ('invalid_state — zero models'), so this launcher refuses it before any image build. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in ${env_key_dest}) or remove the field, then re-run."
  fi
  if [[ -n "$commands" ]]; then
    env_die "$models has a !command credential (provider(s): $commands) — a command credential would run per request inside the sandbox, where no host secret belongs. Set \"apiKey\": \"\${<PROVIDER>_API_KEY}\" (the key value goes in ${env_key_dest}), then re-run."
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

env_var_ref_name() {
  local v="$1" re
  re='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  [[ "$v" =~ $re ]] || return 1
  printf '%s' "$v" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/'
}
