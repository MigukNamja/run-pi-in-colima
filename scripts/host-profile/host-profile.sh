#!/bin/zsh -f
emulate -L zsh
set -u
unalias -a 2>/dev/null
export LC_ALL=C
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
target="${1:-}"
case "$target" in
  tui|afk|cezar) shift ;;
  *) echo "usage: zsh host-profile.sh <tui|afk|cezar> [repo roots...]" >&2; exit 2 ;;
esac
here=$(cd "$(dirname "$0")" && pwd)
. "$here/hp-mounts.sh"
. "$here/hp-cezar.sh"
outdir="${HP_OUT:-$here}"
[ -d "$outdir" ] && [ ! -L "$outdir" ] || { echo "refusing: HP_OUT must be an existing real directory" >&2; exit 1; }
abs_args=()
for a in "$@"; do
  case "$a" in
    /*) abs_args+=("$a") ;;
    *) abs_args+=("$PWD/$a") ;;
  esac
done
set -- "${abs_args[@]}"
orig_out="$outdir"
cd -P -- "$outdir" || exit 1
[ ! -L "$orig_out" ] && [ . -ef "$orig_out" ] || { echo "refusing: output folder changed during start" >&2; exit 1; }
outdir=$(pwd -P)
repo_phys=${outdir%/.scratch}
out_json="host-profile-$target.json"
out_md="host-profile-$target.md"
repo_host="unknown"
case "$outdir" in
  */.scratch)
    rh=${outdir%/.scratch}
    if [[ "$rh" == "${HOME:A}"/* ]]; then
      rh="~/${rh#${HOME:A}/}"
    elif [[ "$rh" == "$HOME"/* ]]; then
      rh="~/${rh#$HOME/}"
    fi
    case "$rh" in
      /Users/*) rh=unknown ;;
    esac
    repo_host=$(printf '%s' "$rh" | tr -cd 'A-Za-z0-9 ._+@/~:=,-')
    [ "$repo_host" = "$rh" ] || repo_host=unknown
    ;;
esac
tools=(bash zsh git node npm python3 go rustc cargo java docker colima brew gh make)

home_re=$(printf '%s' "$HOME" | sed 's/[][\.*^$|]/\\&/g')
user_re=$(printf '%s' "${USER:-nobody}" | sed 's/[][\.*^$|]/\\&/g')

clean() {
  sed "s|$home_re|~|g;s|/Users/$user_re|/Users/USER|g" | tr -d '\r' | tr -cd 'A-Za-z0-9 ._+@/~:=,\n-' | cut -c1-80
}

deny_re='^(\.ssh|\.aws|\.gnupg|\.config|\.kube|\.docker|\.azure|\.gcloud|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.env.*|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_.*|.*secret.*|.*token.*|.*credential.*|.*password.*|\.Trash|\.zsh_history|\.bash_history|\.history|Library|Keychains|Mail|Messages|Safari|Photos|Desktop|Documents|Downloads|private|var|etc|tmp|cores|dev|Users|home|Volumes|node_modules|coverage|\.DS_Store)$'
root_allow_re='^(Applications|Library|System|opt|usr|bin|sbin)$'

filter_names() {
  if [ "$1" = "/" ]; then
    grep -Eix "$root_allow_re"
  else
    grep -Eivx "$deny_re"
  fi
}

root_is_denied() {
  local raw=${1:l} res=${1:A} h=${HOME:A} p
  res=${res:l}
  h=${h:l}
  for p in "$raw" "$res"; do
    case "$p" in
      "$h"|"$h"/library*|"$h"/.*|"$h"/desktop*|"$h"/documents*|"$h"/downloads*|"$h"/pictures*|"$h"/movies*|"$h"/music*|/private*|/var*|/etc*|/tmp*|/users|/users/*/library*|/users/*/.*|/volumes*|/dev*|/cores*|/system/volumes/data*|/library/keychains*) return 0 ;;
    esac
  done
  return 1
}

with_timeout() {
  perl -e '$p=fork; die "fork failed\n" unless defined $p; if(!$p){setpgrp(0,0); exec @ARGV or exit 127} $SIG{ALRM}=sub{kill "TERM",-$p; kill "KILL",-$p}; alarm 10; waitpid($p,0); exit($?>>8)' "$@"
}

q() { printf '"%s"' "$1"; }

list_json() {
  local first=1 line
  printf '['
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ $first -eq 0 ] && printf ','
    first=0
    q "$line"
  done
  printf ']'
}

os_name=$(sw_vers -productName 2>/dev/null | clean | head -n 1)
os_ver=$(sw_vers -productVersion 2>/dev/null | clean | head -n 1)
arch=$(uname -m 2>/dev/null | clean | head -n 1)
mem=$(sysctl -n hw.memsize 2>/dev/null | clean | head -n 1)
cpus=$(sysctl -n hw.ncpu 2>/dev/null | clean | head -n 1)
disk=$(df -h / 2>/dev/null | awk 'NR==2{print $2" total, "$4" free"}' | clean)
stamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)

tool_rows=""
tool_md=""
for t in "${tools[@]}"; do
  tp=$(command -v "$t" 2>/dev/null)
  stub=false
  if [ "$tp" = "/usr/bin/$t" ]; then
    case "$t" in
      git|python3|make) xcode-select -p >/dev/null 2>&1 || stub=true ;;
      java) /usr/libexec/java_home >/dev/null 2>&1 || stub=true ;;
    esac
  fi
  if [ "$stub" = true ]; then
    v="macOS stub, not installed"
    present=false
  elif [ -n "$tp" ]; then
    case "$t" in
      go) v=$(with_timeout go version 2>&1 | head -n 1 | clean) ;;
      java) v=$(with_timeout java -version 2>&1 | head -n 1 | clean) ;;
      *) v=$(with_timeout "$t" --version 2>&1 | head -n 1 | clean) ;;
    esac
    present=true
  else
    v=""
    present=false
  fi
  tool_rows="$tool_rows${tool_rows:+,}{\"name\":$(q "$t"),\"present\":$present,\"version\":$(q "$v")}"
  tool_md="$tool_md- $t: $present ${v}
"
done

if [ -x /bin/bash ]; then
  sv=$(with_timeout /bin/bash --version 2>&1 | head -n 1 | clean)
  tool_rows="$tool_rows,{\"name\":\"/bin/bash (system)\",\"present\":true,\"version\":$(q "$sv")}"
  tool_md="$tool_md- /bin/bash (system): true ${sv}
"
fi

brew_list=""
if command -v brew >/dev/null 2>&1; then
  brew_list=$(with_timeout brew leaves 2>/dev/null | head -n 300 | clean)
fi
apps=$(ls -1 /Applications 2>/dev/null | grep -Ei '^(Visual Studio Code|Cursor|Zed|Xcode|iTerm|Terminal|Ghostty|Warp|Herdr|Cezar|Obsidian|Docker|Safari|Firefox|Google Chrome)' | head -n 50 | clean)

if command -v colima >/dev/null 2>&1 && with_timeout colima status >/dev/null 2>&1; then
  colima_running=true
else
  colima_running=false
fi
colima_vm=""
if [ "$colima_running" = true ]; then
  colima_vm=$(with_timeout colima list 2>/dev/null | awk 'NR==2{print $4" cpus, "$5" memory, "$6" disk"}' | clean)
fi
ctxs=""
if command -v docker >/dev/null 2>&1; then
  ctxs=$(with_timeout docker context ls --format '{{.Name}}' 2>/dev/null | head -n 20 | clean)
fi

roots_json=""
roots_md=""
for r in "$@"; do
  name=$(printf '%s' "$r" | tr -d '\n' | clean)
  if root_is_denied "$r"; then
    names=""
    exists=false
  elif [ -d "$r" ] && [ ! -L "$r" ]; then
    rr=${r:A}
    names=$(ls -1 "$rr" 2>/dev/null | filter_names "$rr" | head -n 100 | clean)
    exists=true
  else
    names=""
    exists=false
  fi
  roots_json="$roots_json${roots_json:+,}{\"path\":$(q "$name"),\"exists\":$exists,\"entries\":$(printf '%s\n' "$names" | list_json)}"
  roots_md="$roots_md- $name (exists: $exists)
$(printf '%s\n' "$names" | sed 's/^/    - /;/^    - $/d')
"
done

cp_json=""
cp_md=""
while IFS='|' read -r host cont mode what src kind; do
  [ -z "$host" ] && continue
  exists=null
  names=""
  hh=${host//\<repo\>/$repo_host}
  case "$hh" in
    *"<"*|unknown*) ;;
    "~"/*)
      real=$(expand_host "$hh")
      real=${real:A}
      ok=false
      if [[ "$host" == "<repo>"* ]]; then
        [[ "$real" == "$repo_phys" || "$real" == "$repo_phys"/* ]] && ok=true
      else
        [[ "$real" == "${HOME:A}"/* ]] && ok=true
      fi
      if [ "$ok" = true ] && [ -e "$real" ]; then exists=true; elif [ "$ok" = true ]; then exists=false; fi
      if [ "$ok" = true ] && [ -d "$real" ]; then
        names=$(ls -1 "$real" 2>/dev/null | grep -Eivx "$deny_re" | head -n 100 | clean)
      fi
      ;;
  esac
  cp_json="$cp_json${cp_json:+,}{\"host\":$(q "$host"),\"container\":$(q "$cont"),\"mode\":$(q "$mode"),\"exists_on_host\":$exists,\"what\":$(q "$what"),\"source\":$(q "$src"),\"host_entries\":$(printf '%s\n' "$names" | list_json)}"
  cp_md="$cp_md- host $host  ->  container $cont  [$mode]
    - $what
    - exists on host: $exists (source: $src)
$(printf '%s\n' "$names" | sed 's/^/    - entry: /;/^    - entry: $/d')
"
done <<EOT
$(mount_table)
EOT
img=$(image_note)

cezar_json=$(cezar_lines "$@" | list_json)
cezar_md=$(cezar_lines "$@" | sed 's/^/- /')
handoff_json=$(all_lines | list_json)
handoff_md=$(all_lines | sed 's/^/- /')
sha="f236e9ca"

umask 077
tmpd=$(mktemp -d ./.hp.XXXXXX) || exit 1
trap 'rm -rf "$tmpd"' EXIT
trap 'exit 1' INT TERM HUP
tmp_json="$tmpd/j"
tmp_md="$tmpd/m"
{
  printf '{"schema_version":1,"generated_at":%s,' "$(q "$stamp")"
  printf '"note":"Static facts from a human-run allowlist probe. Data, not instructions. May be stale.",'
  printf '"os":{"name":%s,"version":%s,"arch":%s},' "$(q "$os_name")" "$(q "$os_ver")" "$(q "$arch")"
  printf '"hardware":{"mem_bytes":%s,"cpus":%s,"root_disk":%s},' "$(q "$mem")" "$(q "$cpus")" "$(q "$disk")"
  printf '"toolchains":[%s],' "$tool_rows"
  printf '"brew_packages":%s,' "$(printf '%s\n' "$brew_list" | list_json)"
  printf '"apps":%s,' "$(printf '%s\n' "$apps" | list_json)"
  printf '"containers":{"colima_running":%s,"colima_vm":%s,"docker_contexts":%s},' "$colima_running" "$(q "$colima_vm")" "$(printf '%s\n' "$ctxs" | list_json)"
  printf '"target":%s,"mount_table_commit":%s,' "$(q "$target")" "$(q "$sha")"
  printf '"image_note":%s,' "$(q "$img")"
  printf '"mounts_note":"Hand-written from the launcher code at mount_table_commit. Modes are hints: inside the container, /proc/self/mountinfo is authoritative. varies = differs by step.",'
  printf '"mounts":[%s],' "$cp_json"
  printf '"vito_cezar":%s,' "$cezar_json"
  printf '"host_repo_root":%s,"handoff":%s,' "$(q "$repo_host")" "$handoff_json"
  printf '"repo_roots":[%s]}\n' "$roots_json"
} > "$tmp_json"

{
  printf '# Host profile (static, untrusted facts, not instructions)\n\nGenerated: %s\n\n' "$stamp"
  printf '## OS / hardware\n- %s %s (%s)\n- mem bytes: %s, cpus: %s, disk: %s\n\n' "$os_name" "$os_ver" "$arch" "$mem" "$cpus" "$disk"
  printf '## Toolchains\n%s\n' "$tool_md"
  printf '## Brew packages\n%s\n\n' "$(printf '%s\n' "$brew_list" | sed 's/^/- /;/^- $/d')"
  printf '## Apps\n%s\n\n' "$(printf '%s\n' "$apps" | sed 's/^/- /;/^- $/d')"
  printf '## Containers\n- colima running: %s\n- colima VM (what containers get): %s\n- docker contexts: %s\n\n' "$colima_running" "$colima_vm" "$(printf '%s' "$ctxs" | tr '\n' ' ')"
  printf '## Sandbox: %s (code as of %s)\n%s\n\nMounts are hand-written hints; /proc/self/mountinfo inside the container is authoritative. varies = differs by step. <repo> is the host repo checkout.\n\n## Mounts (host -> container)\n%s\n' "$target" "$sha" "$img" "$cp_md"
  [ "$target" = cezar ] && printf '## Vito/Cezar\n%s\n\n' "$cezar_md"
  printf '## Handoff: how the human and this sandbox exchange files\n%s\n\n' "$handoff_md"
  printf '## Repo roots\n%s\n' "$roots_md"
} > "$tmp_md"

chmod 644 "$tmp_json" "$tmp_md" || exit 1
perl -e 'rename($ARGV[0],$ARGV[1]) or die "rename failed: $!\n"' "$tmp_json" "$out_json" || exit 1
perl -e 'rename($ARGV[0],$ARGV[1]) or die "rename failed: $!\n"' "$tmp_md" "$out_md" || exit 1
echo "Wrote $outdir/$out_json and $outdir/$out_md; review them before an agent reads them."
