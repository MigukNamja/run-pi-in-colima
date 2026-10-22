# launchers.sh — the installer's launchers phase (slice ③ of the installer
# split, #129; the shape proofs were slices ① and ②, bin/lib/afkslice.sh and
# bin/lib/interactiveslice.sh). Installer-PRIVATE: never shipped to
# provisioned repos, never in the manifest. Sourced by bin/init-repo.sh alone.
#
# phase_launchers
#   One entry function, explicit args in: none — the phase's inputs are the
#   config globals (below). Pure render + verify: no stock init, no docker,
#   no host-config reads.
#   Config globals in: PK_REQUIRED_LIST (the derived names both launchers
#     bake as PROVIDER_KEY_NAMES), SCRIPT_DIR (tpl location). The shipped
#     set it verifies is the module's (shipmanifest_verify — bin/lib/
#     shipmanifest.sh, sourced below; #152 C1, #59).
#   Host helpers consumed, NOT defined here (the caller provides them, as
#     before): die, info, warn. secret_literal_gate is NOT the caller's: this
#     module sources secretgate.sh for it (#142 — a phase carries the gate it
#     calls, so the module graph has no edge back into bin/init-repo.sh). It
#     is the die-policy wrapper over the shape matchers (the matchers carry
#     the SHAPE, the call sites carry the POLICY, #62).
#   Ordering constraint: launchers render only after both slices' artifacts
#     exist — the orchestrator's sequence (AFK phase → interactive-scaffold
#     phase → this phase) enforces it; the phase assumes it and does not
#     re-verify slice artifacts. The bin/lib ship step is shipmanifest_ship
#     in the AFK phase module (the set's single owner is bin/lib/
#     shipmanifest.sh, #152 phase C1) — the launchers source those libs at
#     runtime; the verify loop below confirms they exist by the end of
#     provisioning.
#   Artifacts written: bin/tui.sh (regenerated every run; hand-edits are
#     lost), bin/afk.sh (same) — byte-identical to the frozen goldens
#     (test/fixtures/templates/*.golden, pinned by test/templategolden.test.
#     mjs and this module's suite); legacy .sandcastle/{pi-tui,afk}.sh paths
#     migrate (removed — #22/#21).
#   Verdict buckets set: none — the phase communicates via artifacts and
#     die(); the post-provision verify loop refuses ANY missing shipped file
#     ("provisioning incomplete: $f") instead of a soft warning.
#   Dies on refusal (host die()): any render_template failure, any shipped
#     file missing after the renders, any secret literal in a launcher.
#
# Gate coverage (#129): the phase gates BOTH generated launchers.
# bin/afk.sh was already gated (the AFK gate call carried it); bin/tui.sh
# joins — strict coverage growth, zero rendered-byte change. The AFK gate
# call drops the launcher file-arg (its render happens here now); the
# interactive gate call site (Dockerfile + tui.mts) stays installer-side.
#
# Out of bounds: the launcher templates' CONTENT (bin/lib/tpl/*.tpl — the
# #126 gate-consolidation rewrite owns it; this module only moves the
# render/verify call sites), every other installer section, the shipped-files
# manifest LIST (the launchers stay shipped artifacts; this module does not).

# bash 5.2 patsub_replacement opt-out (same as render.sh — this module calls
# render_template).
if shopt -u patsub_replacement 2>/dev/null; then :; fi

LAUNCHERS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$LAUNCHERS_DIR/render.sh" || return 1      # render_template
source "$LAUNCHERS_DIR/secretgate.sh" || return 1  # secret_literal_gate over both generated launchers (#142)
source "$LAUNCHERS_DIR/shipmanifest.sh" || return 1  # shipmanifest_verify — the shipped set's single owner (#152 C1, #59)
source "$LAUNCHERS_DIR/sentences.sh" || return 1   # the shared refusal sentences' single owner (#170) — SENTENCE_ARGS feeds both renders

phase_launchers() {
  info "Writing bin/tui.sh (launcher)…"
  mkdir -p bin
  # Legacy path migration: the launcher moved from .sandcastle/ to bin/ and was
  # renamed (issue #22). Interactive-owned — safe to delete; if git-tracked,
  # commit the deletion.
  if [[ -f .sandcastle/pi-tui.sh ]]; then
    rm -f .sandcastle/pi-tui.sh
    info "removed legacy .sandcastle/pi-tui.sh (launcher moved to bin/tui.sh — commit the deletion)"
  fi
  render_template bin/tui.sh "$SCRIPT_DIR/lib/tpl/tui.sh.tpl" \
    "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
    "${SENTENCE_ARGS[@]}" \
    || die "template render failed: bin/tui.sh (bin/lib/tpl/tui.sh.tpl missing or corrupt?) — re-run bin/init-repo.sh to re-render."
  chmod +x bin/tui.sh

  info "Writing bin/afk.sh (launcher)…"
  # Legacy path migration: the launcher moved from .sandcastle/ to bin/
  # (issue #21). AFK-owned — safe to delete; if git-tracked, commit the
  # deletion.
  if [[ -f .sandcastle/afk.sh ]]; then
    rm -f .sandcastle/afk.sh
    info "removed legacy .sandcastle/afk.sh (launcher moved to bin/afk.sh — commit the deletion)"
  fi
  render_template bin/afk.sh "$SCRIPT_DIR/lib/tpl/afk.sh.tpl" \
    "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
    "${SENTENCE_ARGS[@]}" \
    || die "template render failed: bin/afk.sh (bin/lib/tpl/afk.sh.tpl missing or corrupt?) — re-run bin/init-repo.sh to re-render."
  chmod +x bin/afk.sh

  # Secret-literal gate over the generated launchers (spec §8): generated
  # runner files must never carry key material — they are re-buildable,
  # committed artifacts. bin/afk.sh was gated at its old render site; the
  # render moved here, and the gate follows it (bin/tui.sh joins — strict
  # coverage growth).
  secret_literal_gate bin/afk.sh bin/tui.sh

  # Shipped-files manifest, consumer 1 of 3 (#59): everything the installer
  # installs outside .sandcastle/ must exist by now — a provisioning writer
  # that forgets a file dies here instead of at the launcher's first run.
  # The set and the iteration live in bin/lib/shipmanifest.sh (#152 C1).
  shipmanifest_verify
}
