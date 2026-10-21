#!/usr/bin/env bash
# deploykey.sh — the sandbox's ONE git credential (ADR-0008), module-owned.
#
# Sourced by bin/init-repo.sh and BOTH launchers (bin/tui.sh, bin/afk.sh) —
# the same one-rule/three-adapters shape envcheck.sh uses, so they cannot drift.
#
# What this module owns:
#   - the host-side key location and its classification (exists, mode 0600,
#     OpenSSH PEM shape) — never echoed, never read into a variable;
#   - the container asset set written at install time — a copy of the key,
#     an ssh_config that resolves BOTH `github.com` and the host checkout's
#     `github-<repo>` alias (research §6.1) to the deploy key, and a pinned
#     known_hosts;
#   - the host identity assertion — the ONLY signal distinguishing this
#     repo's deploy key (`Hi owner/repo!`) from an account key (`Hi username!`).
#     ADR-0008 §4: replaces the removed exit-128 tripwire; it must refuse, not warn.
#
# The assets land in .sandcastle/ssh/ (fully gitignored, generated every run,
# never an image input — ADR-0008 §2) and are bind-mounted read-only at
# /home/agent/.ssh by both runners. StrictHostKeyChecking is `yes` with the
# pinned known_hosts; `accept-new` and `no` are deliberately absent — a
# host-key prompt inside a sandbox is a hang, and `no` is the MITM hole.
#
# Refusal discipline (same as keygate.sh): name the file, the reason and the
# fix; never echo key bytes. `dk_die` is module-local so the module never
# depends on a caller's `die`.

# --- paths ------------------------------------------------------------------
# dk_paths REPO — sets the globals every other function reads.
dk_paths() {
  local repo="$1"
  DK_REPO="$repo"
  DK_KEY_SRC="${HOME}/.ssh/repos/${repo}_deploy_rw"   # written BY THE HUMAN, never by us
  DK_DIR=".sandcastle/ssh"
  DK_KEY="${DK_DIR}/pi-deploy-key"
  DK_CONF="${DK_DIR}/config"
  DK_KNOWN="${DK_DIR}/known_hosts"
  DK_CTR_DIR="/home/agent/.ssh"
  DK_CTR_KEY="${DK_CTR_DIR}/pi-deploy-key"
  DK_ALIAS="github-${repo}"
}

dk_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

# dk_file_mode FILE — portable octal mode (GNU stat, then BSD stat).
dk_file_mode() {
  stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1" 2>/dev/null
}

# dk_key_reject FILE — prints the refusal reason, exits 1; silent when the
# file passes (exists · regular · 0600 · OpenSSH PEM header).
dk_key_reject() {
  local f="$1" mode first
  [[ -e "$f" ]] || { echo "missing"; return 0; }
  [[ -f "$f" ]] || { echo "not-a-regular-file"; return 0; }
  mode="$(dk_file_mode "$f")"
  [[ "$mode" == "600" ]] || { echo "mode-${mode:-unknown}"; return 0; }
  first="$(head -n 1 "$f" 2>/dev/null)"
  case "$first" in
    "-----BEGIN OPENSSH PRIVATE KEY-----") ;;
    "-----BEGIN RSA PRIVATE KEY-----") echo "pem-rsa (ssh-keygen -p -f $f upgrades it)"; return 0 ;;
    "") echo "empty"; return 0 ;;
    *) echo "not-a-private-key (first line is not an OpenSSH PEM header)"; return 0 ;;
  esac
  return 1
}

# dk_require_file FILE CONTEXT — fail-closed classification with the fix.
dk_require_file() {
  local f="$1" ctx="$2" why
  why="$(dk_key_reject "$f")" || return 0
  dk_die "${ctx}: deploy key ${f} ${why}.
  The sandbox's git credential is this repo's read-write deploy key
  (ADR-0008) — nothing else. Create it on the host:
    ssh-keygen -t ed25519 -C '${DK_REPO} deploy rw' -f ~/.ssh/repos/${DK_REPO}_deploy_rw -N ''
    chmod 600 ~/.ssh/repos/${DK_REPO}_deploy_rw
  then register the .pub half as a read-write deploy key on the repo
  (Settings → Deploy keys → Allow write access) and re-run bin/init-repo.sh."
}

# dk_greeting_verdict OUT — pure classification of an `ssh -T` greeting.
#   0 = this repo's deploy key · 1 = an account key · 2 = anything else.
# Deploy keys greet `Hi <owner>/<repo>!` — the owner half is whatever account
# owns the repo, so only this repo's NAME (and the `<owner>/<repo>` shape) is
# asserted. Anchoring on a bare `Hi <repo>!` never fires: the greeting always
# carries the owner, which is how the first cut of this module misread a
# correct key as an account key.
dk_greeting_verdict() {
  # Precondition: dk_paths ran first (sets DK_REPO) — a bare set -u call dies unbound (#147).
  : "${DK_REPO:?dk_paths must run first}"
  local line
  line="$(printf '%s' "$1" | head -n 1)"
  case "$line" in
    "Hi "*) ;;
    *) return 2 ;;
  esac
  case "$line" in
    "Hi "*"/${DK_REPO}!"*) return 0 ;;
    "Hi "*"!"*) return 1 ;;
    *) return 2 ;;
  esac
}

# dk_host_identity — ADR-0008 §4. Probe with the deploy key and assert the
# greeting names THIS REPO, not an account. `-F /dev/null` is load-bearing:
# IdentitiesOnly does NOT suppress identities configured in ~/.ssh/config
# (research §6.2), and a stray `Host github.com` block would silently shadow
# the -i above.
dk_host_identity() {
  local out rc
  # No pipe here: the exit status must be ssh's, and `set -e` in the caller
  # would otherwise abort on the assignment before `rc` is read.
  out="$(ssh -F /dev/null -i "$DK_KEY_SRC" -o IdentitiesOnly=yes \
             -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
             -T git@github.com 2>&1)" && rc=0 || rc=$?
  out="${out//$'\r'/}"
  # #147: capture before dispatch — under set -e a bare call aborts before the refusal can print.
  local verdict=0
  dk_greeting_verdict "$out" || verdict=$?
  case "$verdict" in
    0) return 0 ;;
    1)
      dk_die "deploy key ${DK_KEY_SRC} authenticated as an ACCOUNT ($(printf '%s' "$out" | head -n 1)).
  Any greeting of the form 'Hi <username>!' means an account key was offered,
  and on a private repo it MASKS as 'Repository not found' (research §6.2).
  Deploy keys greet 'Hi <owner>/<repo>!'. Check that ${DK_KEY_SRC} is the
  key you registered, and that its .pub half is on the repo as a deploy key." ;;
    *)
      # Offline / DNS / port 22 blocked is not a key defect — say so rather
      # than sending the human to re-register a working key.
      dk_die "cannot verify ${DK_KEY_SRC} against github.com (ssh exit ${rc}):
$(printf '%s' "$out" | tail -n 3)
  This is a connectivity result, not a key verdict. Re-run when GitHub is
  reachable; ADR-0008 refuses to provision the sandbox credential unverified." ;;
  esac
}

# dk_write_assets — installer side: the three generated files, 0700 dir.
# Secrets discipline: the key is COPIED (never symlinked, so the sandbox cannot
# reach the host path), and only its public half ever reaches stdout.
dk_write_assets() {
  mkdir -p "$DK_DIR" || dk_die "cannot create ${DK_DIR}."
  chmod 700 "$DK_DIR"
  # -f: overwrite in place each run (the source may have been rotated).
  # The write is NOT atomic-on-failure, so the key copy happens last: a
  # half-written asset set never looks complete to the launchers.
  rm -f "$DK_CONF" "$DK_KNOWN" "$DK_KEY"
  cat > "$DK_CONF" <<EOF
# Generated by bin/init-repo.sh (ADR-0008) — do not edit; regenerated each run.
# Mounted read-only at ${DK_CTR_DIR}/ inside the sandbox.
Host github.com ${DK_ALIAS}
  HostName github.com
  User git
  IdentityFile ${DK_CTR_KEY}
  IdentitiesOnly yes
  UserKnownHostsFile ${DK_CTR_DIR}/known_hosts
  StrictHostKeyChecking yes
EOF
  chmod 600 "$DK_CONF"
  ssh-keyscan -t rsa,ecdsa,ed25519 github.com 2>/dev/null > "$DK_KNOWN" || true
  [[ -s "$DK_KNOWN" ]] || dk_die "ssh-keyscan could not pin GitHub's host keys (known_hosts is empty).
  The sandbox refuses StrictHostKeyChecking=no (ADR-0008 §1), so a pinned
  file is required. Re-run bin/init-repo.sh with github.com reachable."
  chmod 644 "$DK_KNOWN"
  cp "$DK_KEY_SRC" "$DK_KEY" && chmod 600 "$DK_KEY" \
    || dk_die "cannot copy ${DK_KEY_SRC} into ${DK_KEY}."
}

# dk_require_ready — launcher side: local-only (no network, no ssh probe, so a
# launch never depends on GitHub being up). Proves the asset set is complete
# and that the mounted key is the deploy key shape.
dk_require_ready() {
  local f why
  for f in "$DK_KEY" "$DK_CONF" "$DK_KNOWN"; do
    [[ -f "$f" ]] || dk_die "${f} missing — run bin/init-repo.sh (the sandbox's git credential is generated at install time, ADR-0008)."
  done
  why="$(dk_key_reject "$DK_KEY")" || return 0
  dk_die "${DK_KEY} ${why} — regenerate it: rm -rf ${DK_DIR} && bin/init-repo.sh"
}

# dk_report — installer summary line (no secret, no fingerprint of the private
# half; the public half is not even read here).
dk_report() {
  printf '  deploy key: %s → %s (rw, repo-scoped)\n' "$DK_KEY_SRC" "$DK_CTR_KEY"
}
