# secretgate.sh — secret-literal gate matcher (spec §8, issue #40, M10),
# extracted so tests can exercise it offline: test/secretgate.test.mjs.
# Sourced by bin/init-repo.sh, whose secret_literal_gate wrapper turns a hit
# into the fail-closed die ("SECRET LITERAL detected in …").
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
