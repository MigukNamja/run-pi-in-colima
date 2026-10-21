# render.sh — template rendering for the installer's generated payloads
# (issue #61). The payloads live as template files in bin/lib/tpl/ — the
# single source the installer reads and the tests read (no more
# regex-scraping heredocs out of bin/init-repo.sh) — and are rendered into
# the scaffold by render_template. ADR-0004 amendment (2026-10-18): the
# generator single-source-of-truth moved from heredocs to template files;
# the decision's substance is unchanged (launchers live in bin/, artifacts
# are regenerated every run).
#
# Templates are installer-side only: the provisioned repo receives RENDERED
# artifacts, never the templates. Sourced by bin/init-repo.sh alone.

# bash 5.2 turned on patsub_replacement, which makes a bare `&` in a
# ${var//pat/repl} replacement expand to the matched text — values like an
# extension list or a URL would silently corrupt. The repo targets bash 3.2,
# where `&` is literal; opt back out so render_template (and every other
# ${var//} in the installer) keeps 3.2 semantics on 5.2+ hosts.
if shopt -u patsub_replacement 2>/dev/null; then :; fi

# render_template DST SRC [NAME=VALUE...]
#   Reads template SRC, replaces every __NAME__ placeholder with the VALUE
#   given as NAME=VALUE, writes DST. Substitution is bash-native (no sed), so
#   values may contain slashes, ampersands and newlines. Sequential: later
#   NAME=VALUE pairs see earlier substitutions' output — call-site values
#   must not contain __NAME__-shaped tokens (the surviving-placeholder guard
#   below turns a violation into a loud failure). The output is
#   byte-preserving: DST = SRC with the substitutions, nothing added or
#   stripped — the rendered bytes MUST stay identical to what the previous
#   heredoc generator produced, or the image-input hashes change and every
#   user's next run rebuilds both images for nothing (test/templategolden.
#   test.mjs pins this).
#   Fails loudly: 1 missing/unreadable template, 2 malformed NAME=VALUE pair,
#   3 a __NAME__-shaped placeholder survived rendering.
render_template() {
  local dst="$1" src="$2" out kv name value pat
  [[ -f "$src" ]] || { printf 'ERROR: template not found: %s\n' "$src" >&2; return 1; }
  shift 2
  # Command substitution strips trailing newlines; the trailing x guards them
  # back in, so DST keeps the template's exact trailing whitespace.
  out="$(cat "$src" && printf x)" || { printf 'ERROR: cannot read template: %s\n' "$src" >&2; return 1; }
  out="${out%x}"
  for kv in "$@"; do
    if [[ "$kv" != *=* ]]; then
      printf 'ERROR: render_template needs NAME=VALUE pairs, got: %s\n' "$kv" >&2
      return 2
    fi
    name="${kv%%=*}"
    if [[ ! "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      printf 'ERROR: render_template placeholder name must be an identifier, got: %s\n' "$name" >&2
      return 2
    fi
    value="${kv#*=}"
    pat="__${name}__"
    out="${out//"$pat"/$value}"
  done
  if [[ "$out" =~ __[A-Z_][A-Z0-9_]*__ ]]; then
    printf 'ERROR: template %s still has an unrendered placeholder: %s\n' "$src" "${BASH_REMATCH[0]}" >&2
    return 3
  fi
  printf '%s' "$out" > "$dst"
}

# render_entrypoint — the ADR-0007 entrypoint-wrapper render, shared by BOTH
#   phase modules (one function, so byte-fidelity across call sites is
#   structural, not aspirational). Both images bake .sandcastle/entrypoint.sh
#   (Dockerfile[.afk] COPY) and hash it as a build input, but its only render
#   used to live in the interactive slice — which runs AFTER the AFK phase —
#   so on a fresh repo the AFK hash's cat failed and set -e killed the
#   installer with no banner: no fresh install could complete (#159). The
#   template is placeholder-free: rendered bytes == template bytes, and if it
#   ever GAINS a placeholder the correct response is giving both call sites
#   per-image values — never relaxing the render. Runs against the invoking
#   cwd (the repo root — every caller cd's first, #148); the template path
#   resolves from this file's own location, independent of the cwd.
render_entrypoint() {
  local tpl_dir
  tpl_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/tpl"
  render_template .sandcastle/entrypoint.sh "$tpl_dir/entrypoint.sh.tpl" \
    || die "template render failed: .sandcastle/entrypoint.sh (bin/lib/tpl/entrypoint.sh.tpl missing or corrupt?)"
  chmod 0755 .sandcastle/entrypoint.sh
}
