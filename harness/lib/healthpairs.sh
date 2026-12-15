#!/usr/bin/env bash
set -uo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/../.." && pwd)}"
sh="$ROOT/bin/lib/slice/shipmanifest.sh"
if [ ! -f "$sh" ]; then
  echo "healthpairs: $sh is missing — the rendered-mirror pairs come from the ship manifest, and without it every shipped module is scored twice as if it were authored. Repair: bin/init-repo.sh." >&2
  exit 1
fi
. "$sh"
seen=""
for name in $(shipmanifest_service_entries); do
  case " $seen " in *" $name "*) continue ;; esac
  seen="$seen $name"
  src="$(shipmanifest_service_source "$name")"
  canon="$src/src/$name"
  if [ ! -f "$ROOT/$canon" ] && [ -f "$ROOT/$src/src/$name.tpl" ]; then
    canon="$src/src/$name.tpl"
  fi
  printf '%s=%s\n' ".sandcastle/$name" "$canon"
done
exit 0
