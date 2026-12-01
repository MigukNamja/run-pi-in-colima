source "${BASH_SOURCE[0]%/*}/die.sh"
source "${BASH_SOURCE[0]%/*}/value.sh"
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

env_forward_vocabulary_lazy() {
  local envf="$1" gate="$2"
  if [[ -n "$ENV_FORWARD_VOCAB" ]]; then return 0; fi
  ENV_FORWARD_MJS="$(dirname "$envf")/forwards.mjs"
  ENV_FORWARD_VOCAB="$(env_forwardable_names "$ENV_FORWARD_MJS")" || env_die "cannot read the forwardable vocabulary — the detailed reason is printed above; $gate never skips this check."
}

env_forward_name_refusal() {
  local envf="$1" fwd="$2" excluded="$3" name="$4" mjs vocab
  [[ -n "$name" ]] || return 0
  [[ "$excluded" == *" $name "* ]] && return 0
  if env_forward_supplied "$fwd" "$name"; then
    env_forward_vocabulary_lazy "$envf" "the supply gate"
    mjs="$ENV_FORWARD_MJS" vocab="$ENV_FORWARD_VOCAB"
    if [[ " $vocab " == *" $name "* ]]; then return 0; fi
    ENV_FORWARD_LINES+="  $name is declared in $envf (name-only) and supplied by $fwd, but it is not on the forwardable vocabulary ($vocab) — the runner drops any forward not on the allowlist, so $name would resolve to an empty or ambient value in the container with no error. Add $name to FORWARDABLE_NAMES deliberately in $mjs — or remove both lines."$'\n'
    ENV_FORWARD_BAD=$((ENV_FORWARD_BAD+1))
    return 0
  fi
  if [[ -f "$fwd" ]] && grep -qE "^${name}=" "$fwd" 2>/dev/null; then
    ENV_FORWARD_LINES+="  $name is declared in $envf (name-only) but $fwd carries it with an empty value — fill $name=value in $fwd (0600), or remove the name from both files."$'\n'
  else
    ENV_FORWARD_LINES+="  $name is declared in $envf (name-only) but has no supply path — declare it in $fwd (0600, $name=value, never the value in $envf), or remove the $name= line from $envf. An empty value would silently fill from the ambient host env — the injection channel #337 closes."$'\n'
  fi
  ENV_FORWARD_BAD=$((ENV_FORWARD_BAD+1))
}

env_check_forward_names() {
  local envf="$1" fwd="$2"; shift 2
  local name
  ENV_FORWARD_VOCAB="" ENV_FORWARD_MJS="" ENV_FORWARD_LINES="" ENV_FORWARD_BAD=0
  while IFS= read -r name; do
    env_forward_name_refusal "$envf" "$fwd" " $* " "$name"
  done < <(env_forward_empty_names "$envf")
  if [[ "$ENV_FORWARD_BAD" -gt 0 ]]; then
    env_die "credential-proxy gate: $ENV_FORWARD_BAD declared name(s) in $envf unsupplied or undeliverable:\n$ENV_FORWARD_LINES"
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
      env_die "$k is required for this launch but not supplied by $fwd — add $k=value to $fwd (0600, outside the repo tree), then re-run. The store's $fwd is the one source of the value in proxy mode."
    else
      env_die "$k is required for this launch but no forward list exists at $fwd — run bin/bootstrap-store.sh (it writes the store's forwards.env, 0600, outside the repo), then re-run."
    fi
  done
}

env_forward_entry_line() {
  local fwd="$1" k="$2" line
  line="$(grep -E "^${k}=" "$fwd" | head -1)" || return 1
  [[ -n "$line" ]] || return 1
  printf '%s' "$line"
}
