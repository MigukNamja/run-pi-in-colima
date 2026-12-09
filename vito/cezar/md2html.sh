#!/usr/bin/env bash
set -euo pipefail

py="${MD2HTML_PYTHON:-/opt/md2html/bin/python}"
script="${MD2HTML_SCRIPT:-$HOME/.agents/skills/md2html/scripts/md2html.py}"

if [ "${1:-}" = --markdown-version ]; then
  exec "$py" -c 'import markdown; print("markdown", markdown.__version__)'
fi
[ -r "$script" ] || { printf 'md2html: %s is not readable; the skills mount from the host is missing\n' "$script" >&2; exit 3; }
exec "$py" "$script" "$@"
