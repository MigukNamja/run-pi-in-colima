#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../../bin/lib/secretgate.sh"

die() { printf '%s\n' "$*" >&2; exit 7; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

expect() {
  local want="$1" name="$2"
  shift 2
  ( "$@" ) >/dev/null 2>&1
  local got=$?
  if [[ "$got" -ne "$want" ]]; then
    printf 'FAIL %s (want %s got %s)\n' "$name" "$want" "$got" >&2
    fail=1
  fi
}

printf 'const k = "sk-abcdefgh12345";\n' >"$tmp/secret.txt"
printf 'const k = process.env.KEY;\n' >"$tmp/clean.txt"
printf '{"apiKey": "abc"}\n' >"$tmp/json.txt"
printf -- '-----BEGIN RSA PRIVATE KEY-----\n' >"$tmp/pem.txt"

expect 0 secret-hit secret_literal_in "$tmp/secret.txt"
expect 1 secret-miss secret_literal_in "$tmp/clean.txt"
expect 1 secret-absent secret_literal_in "$tmp/none.txt"
expect 0 json-hit json_apikey_literal_in "$tmp/json.txt"
expect 1 json-miss json_apikey_literal_in "$tmp/clean.txt"
expect 0 pem-hit private_key_literal_in "$tmp/pem.txt"
expect 1 pem-miss private_key_literal_in "$tmp/clean.txt"
expect 0 gate-clean secret_literal_gate "$tmp/clean.txt"
expect 7 gate-secret secret_literal_gate "$tmp/secret.txt"
expect 7 gate-pem secret_literal_gate "$tmp/pem.txt"

exit "$fail"
