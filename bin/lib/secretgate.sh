
secret_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eq '(^|[^A-Za-z0-9_])(sk-[A-Za-z0-9]{8}|sk-(proj|svcacct)-[A-Za-z0-9]{8}|ghp_[A-Za-z0-9]{8}|github_pat_[A-Za-z0-9_]{8}|xox[bap]-[A-Za-z0-9]|AKIA[0-9A-Z]{16})' "$1"
}

json_apikey_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eiq 'api[_-]?key"[[:space:]]*:[[:space:]]*"[^$]' "$1"
}

private_key_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eq '^-----BEGIN (OPENSSH|RSA|EC|DSA|PGP) PRIVATE KEY-----$' "$1"
}

secret_literal_gate() {
  local f
  for f in "$@"; do
    if secret_literal_in "$f"; then
      die "SECRET LITERAL detected in $f — generated files must reference env vars, never key values. Remove it before building."
    fi
    if private_key_literal_in "$f"; then
      die "PRIVATE KEY detected in $f — key material must never be a committed or generated git object (the sandbox carries no key; ADR-0012)."
    fi
  done
}
