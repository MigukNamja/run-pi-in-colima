#!/usr/bin/env bash

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"
REPO_ROOT="${script_dir:+$script_dir/../..}"
repo_ok=0
if [[ -n "$REPO_ROOT" ]] && cd "$REPO_ROOT" 2>/dev/null; then
  REPO_ROOT="$(pwd -P)"
  repo_ok=1
else
  REPO_ROOT="${REPO_ROOT:-(unresolved)}"
fi

STORE_DIR="${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"
ENVF=.sandcastle/.env
MODELSF=.sandcastle/models.json
HOST_MODELS="$HOME/.pi/agent/models.json"
FORWARDS="$STORE_DIR/forwards.env"

say()   { printf '%s\n' "$1"; }
note()  { printf '  %s\n' "$1"; }

fmode() {
  stat -f%Lp "$1" 2>/dev/null || stat -c %a "$1" 2>/dev/null || echo unknown
}

fwhen() {
  stat -f%m "$1" 2>/dev/null || stat -c%Y "$1" 2>/dev/null
}

newer_than() {
  local a b
  a="$(fwhen "$1")"; b="$(fwhen "$2")"
  if [[ ! "$a" =~ ^[0-9]+$ || ! "$b" =~ ^[0-9]+$ ]]; then echo "n/a";
  elif [[ "$a" -gt "$b" ]]; then echo "yes";
  elif [[ "$a" -eq "$b" ]]; then echo "equal";
  else echo "no"; fi
}

refs_from_models() {
  node -p 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const k=[];for(const p of Object.values(d.providers||{})){const m=typeof p.apiKey==="string"?p.apiKey.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/):null;if(m)k.push(m[1])}k.join(" ")' "$1" 2>/dev/null
}

names_from_providers_json() {
  node -p 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const k=[];for(const p of Object.values(d.providers||{})){if(typeof p.apiKeyEnv==="string"&&p.apiKeyEnv)k.push(p.apiKeyEnv)}k.join(" ")' "$1" 2>/dev/null
}

uniq_names() {
  printf '%s\n' "$@" | tr ' ' '\n' | sed '/^$/d' | sort -u | tr '\n' ' ' | sed 's/ $//'
}

gh_value() {
  local line val
  line="$(grep -E '^GH_TOKEN=' "$1" 2>/dev/null | tail -1)"
  val="${line#GH_TOKEN=}"
  val="${val#\"}"; val="${val%\"}"
  val="${val#\'}"; val="${val%\'}"
  printf '%s' "$val"
}

say "reconciliation listing (#334 phase 1) — reads only: writes nothing, moves nothing, deletes nothing"
say "prints key NAMES and verdicts only — never values"
say "repo: $REPO_ROOT"
note "paste the output back as-is, even if a line looks wrong — never re-run with bash -x (xtrace expands and would print key values)"
say ""

if [[ "$repo_ok" == 1 ]]; then
  if git rev-parse --git-dir >/dev/null 2>&1; then
    dirty="$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
    head_line="$(git log --oneline -1 2>/dev/null || echo 'no commits')"
    say "TREE: ${dirty} tracked-dirty lines (expect 0) | HEAD: ${head_line}"
  else
    say "TREE: not a git checkout"
  fi
else
  say "TREE: skipped (no repo root — script was moved; store-side lines below still hold)"
fi

if [[ -d "$STORE_DIR" ]]; then
  contents="$(ls -A "$STORE_DIR" 2>/dev/null | tr '\n' ' ' | sed 's/ $//')"
  say "STORE: ${contents}| dir $(fmode "$STORE_DIR") at ${STORE_DIR}"
else
  say "STORE: none (no store at ${STORE_DIR} — legacy checkout)"
fi

if [[ -f "$STORE_DIR/providers.json" ]] && command -v node >/dev/null 2>&1; then
  prov="$(node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const parts=[];for(const [n,p] of Object.entries(s.providers||{})){let o;try{o=new URL(p.upstream).origin}catch{o="(unparseable)"}parts.push(n+":"+o+":"+p.port+"->"+p.apiKeyEnv)}const b=parts.join(" ");console.log(("v"+(s.version||"?")+(b?" "+b:"")).trim())' "$STORE_DIR/providers.json" 2>/dev/null || echo "(unparseable providers.json — do not paste the raw file; ask the session for a names-only extraction)")"
  say "PROVIDERS: ${prov}"
else
  say "PROVIDERS: none (no providers.json)"
fi

store_keys=""
if [[ -f "$STORE_DIR/provider-keys.env" ]]; then
  store_keys="$(cut -d= -f1 "$STORE_DIR/provider-keys.env" 2>/dev/null | sed '/^$/d' | tr '\n' ' ' | sed 's/ $//')"
  km="$(fmode "$STORE_DIR/provider-keys.env")"
  if [[ "$repo_ok" == 1 && -f "$ENVF" ]]; then
    kv="$(newer_than "$STORE_DIR/provider-keys.env" "$ENVF")"
  else
    kv="n/a"
  fi
  say "KEYS(store): ${store_keys}| mode ${km} | newer-than-.env: ${kv}"
  if [[ "$km" != "600" && "$km" != "400" ]]; then
    note "provider-keys.env is ${km}, not 0600 — a second plaintext key set host-readable; phase 2 tightens the mode to 0600 before any adoption"
  fi
else
  say "KEYS(store): none (no provider-keys.env)"
fi

if [[ "$repo_ok" == 1 && -n "$store_keys" && -f "$ENVF" ]]; then
  v=""
  for k in $store_keys; do
    s="$(grep -E "^${k}=" "$STORE_DIR/provider-keys.env" 2>/dev/null)"; src=$?
    e="$(grep -E "^${k}=" "$ENVF" 2>/dev/null)"; erc=$?
    if [[ "$src" == "2" || "$erc" == "2" ]]; then v="$v $k:UNREADABLE";
    elif [[ "$src" == "1" && "$erc" == "1" ]]; then v="$v $k:ABSENT-IN-BOTH";
    elif [[ -z "$e" ]]; then v="$v $k:MISSING-FROM-ENV";
    elif [[ "$s" == "$e" ]]; then v="$v $k:same";
    else v="$v $k:DIFFERS"; fi
  done
  say "KEYS(vs .env):${v}"
else
  say "KEYS(vs .env): (nothing to compare — no store keys, or no repo root / ${ENVF})"
fi

names="$(uniq_names "$(refs_from_models "$MODELSF")" "$(refs_from_models "$HOST_MODELS")" "$(names_from_providers_json "$STORE_DIR/providers.json")" "$store_keys")"

if [[ "$repo_ok" != 1 ]]; then
  say "ENV(.env): skipped (no repo root)"
  say "ENV(sweep): (no repo root)"
elif [[ ! -f "$ENVF" ]]; then
  say "ENV(.env): missing — checkout never provisioned"
  say "ENV(sweep): (no .env)"
else
  found=""
  for k in $names; do
    if grep -qE "^${k}=" "$ENVF" 2>/dev/null; then found="$found $k"; fi
  done
  gh="MISSING"; grep -qE '^GH_TOKEN=..' "$ENVF" 2>/dev/null && gh="present"
  ts="none (retired)"; grep -qE '^TAILSCALE_AUTHKEY=..' "$ENVF" 2>/dev/null && ts="retired — delete the line from .env"
  say "ENV(.env): provider-keys${found:- none}| GH_TOKEN: ${gh} | TAILSCALE_AUTHKEY: ${ts}"
  sweep="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*_API_KEY=' "$ENVF" 2>/dev/null | cut -d= -f1 | tr '\n' ' ' | sed 's/ $//')"
  say "ENV(sweep): ${sweep:-none}"
fi

if [[ -f "$FORWARDS" ]]; then
  fw_names="$(cut -d= -f1 "$FORWARDS" 2>/dev/null | sed '/^$/d' | tr '\n' ' ' | sed 's/ $//')"
  fw_verdict="(no .env to compare)"
  if [[ "$repo_ok" == 1 && -f "$ENVF" ]]; then
    env_gh="$(gh_value "$ENVF")"
    fw_gh="$(gh_value "$FORWARDS")"
    if [[ -z "$fw_gh" ]]; then fw_verdict="gh-token absent";
    elif [[ "$env_gh" == "$fw_gh" ]]; then fw_verdict="gh-token same";
    else fw_verdict="gh-token DIFFERS from .env"; fi
  elif [[ "$repo_ok" != 1 ]]; then
    fw_verdict="(repo root unresolved — .env not checked)"
  fi
  say "FORWARDS: exists ${fw_names}| mode $(fmode "$FORWARDS") | ${fw_verdict}"
else
  say "FORWARDS: none (the flip wizard bootstraps it from .env's GH_TOKEN)"
fi

if [[ "$repo_ok" == 1 && -f "$MODELSF" ]]; then
  dr="$(grep -c '"apiKey": *"${' "$MODELSF" 2>/dev/null)"
  sn="$(grep -c '"apiKey": *"no key required"' "$MODELSF" 2>/dev/null)"
  staged_refs="$(refs_from_models "$MODELSF")"
  unres=""
  for k in $staged_refs; do
    if [[ -f "$STORE_DIR/provider-keys.env" ]]; then
      grep -qE "^${k}=" "$STORE_DIR/provider-keys.env" 2>/dev/null || unres="$unres $k"
    elif [[ -f "$ENVF" ]]; then
      grep -qE "^${k}=" "$ENVF" 2>/dev/null || unres="$unres $k"
    fi
  done
  unres="${unres# }"
  say "MODELS(staged): dollar-refs ${dr:-?} sentinels ${sn:-?} | unresolved: ${unres:-none} | staged-newer-than-store: $(newer_than "$MODELSF" "$STORE_DIR/providers.json")"
else
  say "MODELS(staged): skipped (no repo root or no staged models.json)"
fi

if [[ -f "$HOST_MODELS" ]]; then
  hdr="$(grep -c '"apiKey": *"${' "$HOST_MODELS" 2>/dev/null)"
  hsn="$(grep -c '"apiKey": *"no key required"' "$HOST_MODELS" 2>/dev/null)"
  host_refs="$(refs_from_models "$HOST_MODELS")"
  hunres=""
  for k in $host_refs; do
    if [[ -f "$STORE_DIR/provider-keys.env" ]]; then
      grep -qE "^${k}=" "$STORE_DIR/provider-keys.env" 2>/dev/null || hunres="$hunres $k"
    fi
  done
  hunres="${hunres# }"
  say "MODELS(host): dollar-refs ${hdr:-?} sentinels ${hsn:-?} | refs: ${host_refs:-none} | unresolved-vs-store: ${hunres:-none}"
else
  say "MODELS(host): missing (${HOST_MODELS})"
fi

if command -v docker >/dev/null 2>&1; then
  containers="$(docker ps -a --format '{{.Names}}|{{.Status}}' 2>/dev/null | grep -iE 'sandcastle|rpi-proxy' | tr '\n' ';' | sed 's/;$/ /; s/;/; /g')"
  say "CONTAINERS: ${containers:-none (no sandcastle|rpi-proxy containers, running or stopped)}"
  note "stopped containers hold env residue (containers are not pruned on this host) — phase 2's custody note reads this line; never paste docker inspect Env output anywhere, it prints raw values"
else
  say "CONTAINERS: (docker CLI not found)"
fi

if [[ "$repo_ok" == 1 ]]; then
  path_refs="$(grep -rln '\.sandcastle-secrets' . --exclude-dir=.git --exclude-dir=node_modules 2>/dev/null | head -20 | tr '\n' ' ' | sed 's/ $//')"
  say "STORE-PATH-REFS: ${path_refs:-none} (what references the store path — move-aside re-creates it fresh at the same path)"
else
  say "STORE-PATH-REFS: skipped (no repo root)"
fi

stale=""
for d in "${STORE_DIR}.stale" "${STORE_DIR}.failed" "${STORE_DIR}".stale-* "${STORE_DIR}".failed-*; do
  if [[ -e "$d" ]]; then stale="$stale $d"; fi
done
if [[ -d "${HOME}/.sandcastle-backups" ]]; then
  for d in "${HOME}/.sandcastle-backups"/*; do
    if [[ -e "$d" ]]; then stale="$stale $d"; fi
  done
fi
say "STALE-COPIES:${stale:- none}"
note "any stale copy is a second plaintext key set — phase 2 must not clobber one; delete only after the live-launch proof"

say ""
say "LISTING-COMPLETE"
note "paste every line above back into the session — the verdicts decide phase 2 (move-aside vs reconcile-by-hand)"
