die() { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
