env_valued_nonprovider_name() {
  local envf="$1" excluded="$2" name="$3" val
  [[ -n "$name" ]] || return 1
  [[ "$excluded" == *" $name "* ]] && return 1
  val="$(env_declared_value "$envf" "$name")" || return 1
  [[ -n "$val" ]] || return 1
}

env_valued_line_refusal() {
  local envf="$1" fwd="$2" mjs="$3" vocab="$4" name="$5"
  ENV_PROXY_LINES+="  $name carries a value in $envf — in proxy mode the file holds names only: the ADR-0020 store is the one source of every container-env value, so $fwd (not $envf) must carry $name=value if the name forwards at all. The forwardable vocabulary is: $vocab. Move the value to $fwd (a name not yet listed there also needs a deliberate FORWARDABLE_NAMES change in $mjs) or delete the line from $envf, then re-run."$'\n'
  ENV_PROXY_BAD=$((ENV_PROXY_BAD+1))
}

env_refuse_proxy_valued_nonprovider_entries() {
  local envf="$1" fwd="$2"; shift 2
  local excluded=" $* "
  local name
  ENV_PROXY_LINES="" ENV_PROXY_BAD=0
  while IFS= read -r name; do
    env_valued_nonprovider_name "$envf" "$excluded" "$name" || continue
    env_forward_vocabulary_lazy "$envf" "the valued-line gate"
    env_valued_line_refusal "$envf" "$fwd" "$ENV_FORWARD_MJS" "$ENV_FORWARD_VOCAB" "$name"
  done < <(env_declared_names "$envf")
  if [[ "$ENV_PROXY_BAD" -gt 0 ]]; then
    env_die "credential-proxy gate: $ENV_PROXY_BAD valued non-provider line(s) in $envf — proxy mode is names-only, the ADR-0020 store is the one source of every container-env value:\n$ENV_PROXY_LINES"
  fi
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

env_refuse_proxy_models_shape() {
  local models="$1" refs
  refs="$(env_models_env_ref_names "$models")" || return 0
  [[ -n "$refs" ]] || return 0
  env_die "credential-proxy gate: $models still declares env-var key refs ($(printf '%s' "$refs" | tr '\n' ' ' | sed 's/ $//')) while the credential-proxy store is live — model traffic would route to the direct upstreams with no key resolvable. Run bin/migrate-proxy-stage1.sh (a re-provision re-copies your host config), then re-run."
}

env_refuse_proxy_provider_env_report() {
  local envf="$1" models="$2" n="$3" names="$4" valued="$5" declared="$6"
  local detail="" refs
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

env_refuse_proxy_provider_env_entries() {
  local envf="$1" models="$2"; shift 2
  local k raw n=0 valued="" declared="" names=""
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
    env_refuse_proxy_models_shape "$models"
    return 0
  fi
  env_refuse_proxy_provider_env_report "$envf" "$models" "$n" "$names" "$valued" "$declared"
}

env_refuse_proxy_forward_report() {
  local fwd="$1" n="$2" names="$3" valued="$4" declared="$5"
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

env_refuse_proxy_provider_forward_entries() {
  local fwd="$1"; shift
  local k line val n=0 valued="" declared="" names=""
  [[ -f "$fwd" ]] || return 0
  for k in "$@"; do
    line="$(env_forward_entry_line "$fwd" "$k")" || continue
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
  env_refuse_proxy_forward_report "$fwd" "$n" "$names" "$valued" "$declared"
}
