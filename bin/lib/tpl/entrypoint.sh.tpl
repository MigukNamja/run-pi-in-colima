#!/bin/sh
# sandcastle-entrypoint.sh — copy provisioned config into pi's user-scope dir
# at container start (ADR-0007). models.json + advisor.json are bind-mounted
# read-only at /home/agent/.sandcastle-config/ by the runner and copied into
# /home/agent/.pi/agent/ here — nothing config-ish is baked into the image,
# so provider/advisor edits take effect on the next launch with no rebuild.
#
# models.json lands read-only (444): nothing inside the sandbox may rewrite
# the provider set (pi core never writes it — only auth.json). advisor.json
# stays writable: pi-advisor-flow's /advisor-settings saves work, but the
# change is ephemeral — it dies with the container, and the host/repo copies
# are only ever written on the host (provision re-copies from
# ~/.pi/agent/advisor.json).
#
# Missing sources are tolerated: no models.json mount → pi starts with no
# provider config (both launchers pre-check the staged file and explain the
# fix); no advisor.json → pi-advisor-flow uses its built-in defaults.
# exec must always happen: sandcastle runs the container with no command
# override, so "$@" is the image CMD — sandcastle-hold.sh, the #225 PID-1
# holder whose TERM trap runs the bounded ts-trial teardown (ADR-0013).
set -eu

mkdir -p /home/agent/.pi/agent
if [ -f /home/agent/.sandcastle-config/models.json ]; then
  cp -f /home/agent/.sandcastle-config/models.json /home/agent/.pi/agent/models.json
  chmod 444 /home/agent/.pi/agent/models.json
fi
if [ -f /home/agent/.sandcastle-config/advisor.json ]; then
  cp -f /home/agent/.sandcastle-config/advisor.json /home/agent/.pi/agent/advisor.json
fi

# tmux server config (#234, transparent-holder revision #240): the shared
# pi-work session's tmux server reads this at FIRST start — whichever side
# creates it (the launcher's docker exec or a Tailscale SSH pi-work login).
# tmux is a SESSION HOLDER only — zero tmux TUI features (#240; human
# decision 2026-10-31: Mac-first fidelity, phone fidelity not a priority):
#   - extended-keys on + extended-keys-format csi-u: pi docs tmux.md —
#     for tmux 3.5+ both lines so pi can distinguish Shift+Enter /
#     Ctrl+Enter from plain Enter (3.8's default format is the xterm
#     modifyOtherKeys form; csi-u is pi's prescribed, "most reliable"
#     format; the csi-u option does not exist on tmux 3.2–3.4, so with a
#     3.3a server this line is rejected at startup — harmless, the older
#     single line still applies). Measured: tmux 3.8 decodes both input
#     forms unconditionally (tty-keys.c); the format governs what the
#     pane app receives.
#   - mouse off: tmux must not hijack mouse events in the client chain
#     (herdr's pane; pi's wheel scroll and mouse regions).
#   - escape-time 0: no half-second Escape disambiguation delay.
#   - focus-events on: pi's ?1004 focus reports flow through (redraws on
#     herdr focus switches).
#   - status off: no tmux status bar — it stole a row of the client's pane
#     and is exactly the second-TUI chrome #240 removes.
#   - window-size largest: Mac-first sizing (README's multi-client section
#     documents the trade-off: a phone client crops a Mac-sized pane).
#   - terminal-features RGB (kept): truecolor passthrough.
#   - terminal-features ",xterm*:extkeys" (#243): grant the CLIENT
#     terminal the extkeys feature so tmux sends Eneks (CSI > 4;2m, xterm
#     modifyOtherKeys mode 2 — tmux 3.8 has no kitty protocol) to it. Without
#     this, tmux never asks the client to report modified keys, so Shift+Enter
#     / Ctrl+Enter reach tmux as plain Enter and SUBMIT (#243; the csi-u
#     pane-side format alone cannot help — the modifier never arrives). Why
#     the grant is needed at all: tmux 3.8 identifies the terminal by its
#     XTVERSION reply and matches built-in feature sets by prefix
#     (tty-keys.c strncmp "ghostty ") — Ghostty 1.2+ replies "libghostty ...",
#     which no longer matches (measured live: client_termtype=libghostty,
#     client_termfeatures lacked extkeys). The pattern fnmatch's the client's
#     TERM, xterm-256color on both entry paths (docker exec inherits the Mac
#     shell's TERM; the pi-work SSH wrapper exports the same default).
#     Verified on a scratch 3.8 server with a libghostty-identifying client:
#     without the line Eneks is never sent (bug reproduced); with it Eneks is
#     sent and client CSI 27;2;13~ reaches an Ext-2 pane as CSI 13;2u —
#     pi's NATIVE_SHIFT_ENTER_SEQUENCE. Key-reporting-incapable terminals
#     ignore Eneks (no-op): Terminal.app's Shift+Enter still submits, Ctrl+J
#     stays its newline key (README §Modified Enter keys).
#   - terminal-features ",*:utf8" (#244): tmux 3.8 sets CLIENT_UTF8 only from
#     the -u flag, the TMUX env var, a UTF-8 locale, or this option. The
#     docker-exec'd client has none of the first three (herdr panes carry no
#     LANG/LC_* and the nested-tmux heuristic needs $TMUX), so
#     tty_check_codeset() (tty.c) replaced every non-ACS, non-ASCII cell with
#     literal underscores at paint time, SGR intact — pi's logo half-blocks
#     and braille spinner rendered as "_" in the correct colors, while U+00B7
#     survived via tmux's ACS reverse map (B7 -> '~'). The utf8 feature is
#     {"utf8", NULL, 0}: it only flips CLIENT_UTF8, inert otherwise — exact
#     for herdr's libghostty-vt, which parses UTF-8 natively. Verified on a
#     scratch 3.8 server with a locale-less client: without the line the logo
#     row is 4x '_' and the middot goes out as ACS \x1b(0~; with it ▀▀█,
#     braille, and raw UTF-8 middot all pass through byte-perfect.
# Color QUERIES are a different channel (#240, #241): tmux 3.8 (built from
# source in the image, #241) queries the attached client's terminal at attach
# and answers pane OSC 10/11/4 from the cached reply (forged-terminal probe:
# forged rgb echoed back to the pane; the 3.3a control stayed silent) — so
# pi's query-derived `system` theme works inside the wrap and tui.mts ships
# no theme pin.
# Title + clipboard forwarding (#241 item 2, human decision: enable at
# relaunch): pi emits OSC 0 (terminal title, TUI setTitle) and OSC 52
# (system clipboard, utils/clipboard.js) — both die at tmux unless tmux
# forwards them itself. allow-passthrough stays OFF (#240 policy), and pi
# does no DCS-wrapping anyway, so the native tmux paths are the only route:
#   - set-titles on + string #T: tmux re-emits the pane's captured title to
#     the client — verified: attached client receives ESC]0;<pi title>.
#   - set -s set-clipboard on: tmux parses pane OSC 52 and forwards the set
#     to the client — verified byte-level on a 3.8 scratch server (forged
#     b64 payload reached the client). The default `external` NEVER parses
#     pane OSC 52: input_osc_52 gates on state == 2 (on), same in 3.3a and
#     3.8 source. Window-scoped until tmux 3.4 — the live 3.3a server keeps
#     dropping clipboard sets until the relaunch brings 3.8 (measured:
#     on + Ms override + clipboard feature all fail on 3.3a).
#   - get-clipboard defaults to `buffer`: pane clipboard QUERIES are
#     answered from tmux's own buffers, never the Mac clipboard — the read
#     direction stays closed.
# Whether the Mac clipboard actually receives the forward is herdr's
# renderer call (OSC 52 support unknown from in here); the garbage-in-pane
# risk at copy time is accepted — rollback is deleting the set-clipboard
# line. The emission itself is pi-gated (SSH markers or PI_CLIPBOARD_OSC52,
# pi's own documented lever for multiplexer attaches — exported below).
# Idempotent: written only when absent, so an in-container edit survives for
# the container's life — the file is container-local and a new container
# regenerates it. The tmux server reads the file only at server start: a
# plain bin/tui.sh run (fresh container) picks this up; --attach onto a live
# pre-existing server does not (#236).
if command -v tmux >/dev/null 2>&1 && [ ! -f /home/agent/.tmux.conf ]; then
  printf '%s\n' \
    '# pi sandbox tmux config (#234, #240, #241, #243) — written by the image entrypoint; safe to edit in-container' \
    'set -g extended-keys on' \
    'set -g extended-keys-format csi-u' \
    'set -g mouse off' \
    'set -sg escape-time 0' \
    'set -g focus-events on' \
    'set -g status off' \
    'setw -g window-size largest' \
    'set -as terminal-features ",*:RGB"' \
    'set -as terminal-features ",xterm*:extkeys"' \
    'set -as terminal-features ",*:utf8"' \
    'set -g set-titles on' \
    'set -g set-titles-string "#T"' \
    'set -s set-clipboard on' \
    > /home/agent/.tmux.conf
fi

# pi's OSC 52 emission gate (#241): pi only emits clipboard sets when it
# sees SSH markers; PI_CLIPBOARD_OSC52=1 is pi's documented lever for
# multiplexer attaches that leave none (docker exec direct). Inert until a
# copy happens; the forward that carries it lands with the tmux 3.8 image.
export PI_CLIPBOARD_OSC52=1

# Tailscale sandbox networking (issue #219, D4+D6). With a real
# TAILSCALE_AUTHKEY and the image-baked binaries, start tailscaled
# (userspace networking — unprivileged, pidfile-guarded via ts-trial) and
# join the tailnet as pi-tui-<container hostname> (D2; ephemeral node — the
# D1 key is ephemeral-TYPE. The CMD holder (sandcastle-hold.sh, #225 /
# ADR-0013) runs ts-trial teardown at container stop, so a SIGTERM stop
# logs the node out immediately; the ~30-60 min passive window now only
# catches deaths no signal reaches — docker kill, OOM, VM poweroff). The
# outcome lands on the shared mount for the host launcher to surface (D6):
# pending, then ok, or
# degraded + reason. EVERY failure is non-fatal — pi must never be blocked by
# tailnet trouble — so the whole block runs in a guarded subshell and the
# exec below always happens. No key or no binaries (the AFK image ships
# neither) → the block is inert and no status file is written.
# ts_name_label (#242): sanitize the optional TUI_NAME into a DNS-label
# tailnet name segment — the SAME rule bin/lib/tsname.sh applies on the host
# (launchers), re-implemented here in POSIX sh because the entrypoint is
# baked into the image and cannot source host files. This is the enforcement
# floor: a direct `npx tsx .sandcastle/tui.mts` launch bypasses the launchers,
# so the mint point normalizes whatever arrives. test/tsname.test.mjs runs
# the differential matrix (this function vs the bash module over the same
# inputs, byte-identical outputs) plus idempotency. LC_ALL=C everywhere:
# byte-class matching, locale-independent. Empty in -> empty out.
ts_name_label() {
  printf '%s' "${1:-}" \
    | LC_ALL=C tr '[:upper:]' '[:lower:]' \
    | LC_ALL=C sed -e 's/[^a-z0-9]\{1,\}/-/g' -e 's/^-*//' -e 's/-*$//' \
    | LC_ALL=C cut -c1-4 \
    | LC_ALL=C sed -e 's/-$//'
}
TS_DIR=/home/agent/.tailscale
TS_STATUS_FILE=/home/agent/workspace/.sandcastle/logs/tailscale-status
ts_status() {
  mkdir -p "$(dirname "$TS_STATUS_FILE")" 2>/dev/null || return 0
  printf "%s\n" "$1" > "$TS_STATUS_FILE" 2>/dev/null || return 0
}
if [ -n "${TAILSCALE_AUTHKEY:-}" ] && command -v tailscaled >/dev/null 2>&1; then
  (
    case "$TAILSCALE_AUTHKEY" in
      PASTE_*) ts_status "degraded: TAILSCALE_AUTHKEY is still a placeholder — paste a real key into .sandcastle/.env and relaunch bin/tui.sh"; exit 0 ;;
    esac
    ts_status pending
    # Node name (#242, D2): pi-tui-<label>-<shortid> with an optional launcher
    # label; empty/absent label -> today's exact name (pi-tui-<shortid>). The
    # short ID stays in the name for collision safety (decided 2026-10-31).
    # The container hostname itself is NOT touched (#66: it is the docker
    # exec handle) — only this flag carries the tailnet name.
    TS_LABEL="$(ts_name_label "${TUI_NAME:-}")"
    if [ -n "$TS_LABEL" ]; then
      TS_HOSTNAME="pi-tui-${TS_LABEL}-$(hostname)"
    else
      TS_HOSTNAME="pi-tui-$(hostname)"
    fi
    if ts-trial start; then
      up_ok=""
      i=0
      # --ssh (#220): the Tailscale SSH server runs for the node's whole
      # lifetime - phone/remote shells work with no per-container manual
      # `tailscale set --ssh`, which resets on every recreation. Access is
      # still governed by the tailnet policy's "ssh" rules (accept rule for
      # the sandbox tag), not by this flag.
      while [ "$i" -lt 5 ]; do
        i=$((i + 1))
        if timeout 15 tailscale --socket "$TS_DIR/tailscaled.sock" up --authkey="$TAILSCALE_AUTHKEY" --hostname="$TS_HOSTNAME" --accept-dns=false --ssh >"$TS_DIR/up.log" 2>&1; then
          up_ok=1
          break
        fi
        if [ "$i" -lt 5 ]; then sleep 2; fi
      done
      if [ -n "$up_ok" ]; then
        ts_status ok
      else
        ts_status "degraded: tailscale up failed after 5 attempts — $(tail -n 1 "$TS_DIR/up.log" 2>/dev/null | cut -c1-160) (full log: $TS_DIR/up.log)"
      fi
    else
      ts_status "degraded: tailscaled failed to start — see $TS_DIR/tailscaled.log"
    fi
    exit 0
  ) || true
fi

exec "$@"
