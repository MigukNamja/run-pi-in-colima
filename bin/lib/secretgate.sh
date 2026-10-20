# secretgate.sh — secret-shape matchers (spec §8, issue #40, M10; JSON
# matcher #62) plus the generated-file gate that wraps them, extracted so
# tests can exercise both offline: test/secretgate.test.mjs. Sourced by
# bin/init-repo.sh, and by the phase modules that call the gate
# (bin/lib/afkslice.sh, bin/lib/launchers.sh — each sources it itself, #142:
# the gate lives with the matchers it composes, so a phase never has to reach
# back into the installer that sources it). secret_literal_gate turns a hit
# into the fail-closed die ("SECRET LITERAL detected in …"); the OTHER call
# sites set their own policy (models config: die; advisor config and context
# files: warn) — the matchers carry the SHAPE, the call sites carry the
# POLICY (#62).
#
# Generated runner files (main.mts, both Dockerfiles, tui.mts, prompt.md,
# bin/afk.sh) must never carry key material. The old unanchored pattern
# matched incidental substrings: `sk-[A-Za-z0-9]{8}` hits any word ending in
# "sk-" followed by 8+ alphanumerics (e.g. "risk-12345678"), so ordinary
# prose hard-failed provisioning. Every alternative is now preceded by an
# explicit word-start boundary written in plain POSIX ERE — `(^|[^A-Za-z0-9_])`
# — so it behaves identically on GNU and BSD grep (the gate runs on the
# host): `[[:<:]]` is BSD-only (GNU grep: "Invalid character class name"),
# and `\b` is not portable to BSD. Matching consumes one preceding char, but
# grep -q needs only one hit, so detection is unaffected.
#
# Shapes covered (any provider's common token forms):
#   OpenAI  sk-<8+ alnum>            (legacy)
#           sk-(proj|svcacct)-<8+>   (modern — GreenPT is OpenAI-compatible,
#                                     so these are the likeliest real leaks)
#   GitHub  ghp_<8+>, github_pat_<8+ of [A-Za-z0-9_]>
#   Slack   xoxb|a|p-<alnum>
#   AWS     AKIA<16 uppercase alnum>
# Known trade-off: a token glued INSIDE a longer word run (e.g. a hash
# containing "ghp_…") has no word-start boundary and is not matched — real
# keys appear as standalone tokens in practice, and the boundary is what
# keeps prose from failing provisioning.

# secret_literal_in FILE
#   Exits 0 when FILE contains a key-shaped literal, 1 otherwise (including
#   when FILE does not exist — missing files are skipped, never fatal).
secret_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eq '(^|[^A-Za-z0-9_])(sk-[A-Za-z0-9]{8}|sk-(proj|svcacct)-[A-Za-z0-9]{8}|ghp_[A-Za-z0-9]{8}|github_pat_[A-Za-z0-9_]{8}|xox[bap]-[A-Za-z0-9]|AKIA[0-9A-Z]{16})' "$1"
}

# json_apikey_literal_in FILE (#62)
#   Exits 0 when FILE carries an apiKey-shaped JSON value that is NOT an
#   env-var reference — `"apiKey": "<anything not starting with $>"` (any
#   case, and the api_key spelling). The convention in advisor.json:
#   values like "${GREENPT_API_KEY}" are the correct env reference; a
#   pasted literal is the leak. The generated models.json copy NO LONGER
#   runs this matcher (#95): the keyless sentinel ("no key required") is a
#   legitimate value its "[^"]-not-$ shape cannot know about, so that site
#   dies structurally instead — pk_parse re-run on the copy, per spec §4.2
#   ("parsed once, in one structural module … survives only for
#   advisor.json's warn site"). Matching is
#   case-INSENSITIVE because pi spells the field "apiKey" — the pre-#62
#   inline grep was case-sensitive and therefore matched nothing but the
#   bare sk- half; the JSON half of both guards was effectively dead. An
#   EMPTY value ("") also trips: a literal empty string is not an env
#   reference, so it is flagged like any other non-reference. Missing files
#   are skipped (exit 1), same contract as secret_literal_in.
json_apikey_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eiq 'api[_-]?key"[[:space:]]*:[[:space:]]*"[^$]' "$1"
}

# deploy_key_literal_in FILE (ADR-0008 §3)
#   Exits 0 when FILE carries a PRIVATE KEY PEM header — this repo now ships a
#   real key into the sandbox, so the generated-tree gate must recognise the
#   shape it is protecting. Only the OpenSSH header is matched: an RSA PEM
#   that bin/lib/deploykey.sh already refuses at install time would be a
#   second, quieter way to pass. Prose mentions (this comment, ADR-0008, the
#   rotation spec, whose tests assert the header is ABSENT from output) never
#   contain the header as a standalone line, so they do not trip it.
#   Missing files are skipped (exit 1), same contract as the matchers above.
deploy_key_literal_in() {
  [[ -f "$1" ]] || return 1
  grep -Eq '^-----BEGIN (OPENSSH|RSA|EC|DSA|PGP) PRIVATE KEY-----$' "$1"
}

# secret_literal_gate FILE… (spec §8; moved here from bin/init-repo.sh, #142)
#   The generated-file gate: every FILE must be free of a key-shaped literal
#   (matcher above) AND of a committed private key (ADR-0008 §3) — a hit dies
#   with a message naming the file and the rule it broke. Fail-closed on
#   purpose: generated runner files are re-buildable, committed artifacts, so
#   provisioning stops rather than write key material into git.
#   Consumes the ambient host helper die() (caller-provided, like every lib
#   module's policy helpers); missing files are skipped, never fatal.
secret_literal_gate() {
  local f
  for f in "$@"; do
    if secret_literal_in "$f"; then
      die "SECRET LITERAL detected in $f — generated files must reference env vars, never key values. Remove it before building."
    fi
    # ADR-0008 §3: this repo now carries a real key into the sandbox, so the
    # gate recognises the shape it protects. A committed private key is the
    # one leak that hands away write access to this repo forever.
    if deploy_key_literal_in "$f"; then
      die "PRIVATE KEY detected in $f — key material must never be a committed or generated git object (ADR-0008: .sandcastle/ssh/ is gitignored and generated at install time)."
    fi
  done
}
