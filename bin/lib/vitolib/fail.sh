vito_die() { printf 'vito: %s\n' "$1" >&2; exit "${2:-3}"; }
