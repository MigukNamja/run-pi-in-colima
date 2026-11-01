// Seam: Dockerfile.chief — the Chief image contract (chief-bridge spec §4,
// #254). The launcher behavior lives in test/chiefsh.test.mjs; this file
// pins what the IMAGE bakes and what it must never bake:
//
//   - firstmate at the PINNED ref (the #245 gate verdict pin) — the pin is
//     tracked, diffable content; `bin/chief.sh update NEWREF` re-pins it as
//     a commit. The test hard-asserts the ref so a silent drift (someone
//     bumping it by hand without the update flow) shows up as a diff the
//     human reviews.
//   - the herdr CLI baked in (the #245 gate's P0 gap) with a build-time
//     guard that fails the build if the installer came up empty.
//   - pi installed (firstmate-on-pi; the clone is the distro).
//   - NO credential anywhere: no COPY of .env, no GH_TOKEN ENV, no git
//     credential helper (§6: no push-capable credential — a real question
//     can never become an in-container prompt).
//   - NO raw herdr.sock: no HERDR_SOCKET_PATH container-side (§5); the
//     container's herdr surface is HERDR_BROKER_ADDR → the chief proxy.
//   - the runtime posture: non-root user, chief-owned .pi/agent (the AFK
//     image's ADR-0007 lesson), WORKDIR the firstmate clone, CMD pins
//     FM_BACKEND=herdr, and --restart-no's D1 counterpart: nothing here
//     installs an auto-restart rung.
//
// The build-if-needed hash (bin/lib/imagebuild.sh) covers this FILE's bytes,
// so every drift here forces a rebuild — and this test forces the review.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DOCKERFILE = resolve(ROOT, "Dockerfile.chief");
const text = readFileSync(DOCKERFILE, "utf8");
const lines = text.split("\n");

const code = text.replace(/^#.*$/gm, ""); // comments stripped — assertions below read the actual pact, not its narration
const bakedEnvNames = [...code.matchAll(/^ENV ([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((m) => m[1]);
const cmdIdx = lines.findIndex((l) => l.startsWith("CMD "));

test("Dockerfile.chief: firstmate is baked at the PINNED gate-verdict ref, verified at checkout", () => {
  assert.match(code, /ARG FIRSTMATE_REF="49dc31b287f6f36b5663ac2b9f73bc45c2ebb3bf"/, "the #245 gate verdict pin — a re-pin is a reviewed commit (bin/chief.sh update), never a silent drift");
  assert.match(code, /git clone https:\/\/github\.com\/kunchenguid\/firstmate/, "the gate's clone (README.md:39: the clone is the distro)");
  assert.match(code, /git -C \/home\/chief\/firstmate checkout --detach "\$FIRSTMATE_REF"/, "detached checkout AT the pinned ref");
  assert.match(code, /rev-parse HEAD \| grep -qx "\$FIRSTMATE_REF"/, "the build verifies HEAD == the pin — a partial clone cannot pass");
});

test("Dockerfile.chief: the herdr CLI is baked in with a build-time guard (the #245 gate's P0 gap stays closed)", () => {
  assert.match(code, /herdr\.dev\/install\.sh/, "the gate's documented install path");
  assert.match(code, /command -v herdr/, "the guard");
  assert.match(code, /P0 gap reopens/, "the guard fails the BUILD, loudly — not the first run");
});

test("Dockerfile.chief: pi is installed (firstmate-on-pi)", () => {
  assert.match(code, /npm install -g @earendil-works\/pi-coding-agent/);
});

test("Dockerfile.chief: NO credential ships — no .env copy, no GH_TOKEN ENV, no git credential helper (§6)", () => {
  assert.ok(!/^COPY .*\.env/m.test(text), "the key gate's file is never baked");
  assert.ok(!/^ENV GH_TOKEN/m.test(text), "no push-capable credential in the image");
  assert.ok(!/credential\.helper/.test(text), "no git credential helper baked — the chief's runtime has none to leak");
  assert.ok(!/GH_TOKEN/.test(text.replace(/^#.*$/gm, "")), "GH_TOKEN appears only in comments");
});

test("Dockerfile.chief: NO raw herdr.sock — HERDR_SOCKET_PATH is never set container-side (§5)", () => {
  const code = text.replace(/^#.*$/gm, "");
  assert.ok(!code.includes("HERDR_SOCKET_PATH"), "the container's herdr surface is the proxy addr, never the raw socket");
  assert.ok(!code.includes("herdr.sock"), "no socket path baked anywhere in the file");
});

test("Dockerfile.chief: runtime posture — non-root chief user, chief-owned pi config dir, firstmate WORKDIR, FM_BACKEND=herdr CMD", () => {
  assert.match(text, /USER \$\{CHIEF_UID\}:\$\{CHIEF_GID\}/, "the chief never runs as root");
  assert.match(code, /mkdir -p \/home\/chief\/\.pi\/agent/, "a root-owned ~/.pi breaks models.json (ADR-0007 lesson, pre-empted at build)");
  assert.match(code, /chown -R "\$CHIEF_UID:\$CHIEF_GID"/, "the dirs are chief-owned");
  assert.match(text, /WORKDIR \/home\/chief\/firstmate/, "the primary session launches inside the firstmate clone (#245 gate Q1)");
  assert.ok(cmdIdx >= 0, "a CMD exists");
  assert.match(lines[cmdIdx], /CMD \["\/usr\/local\/bin\/chief-hold\.sh"\]/, "the CMD is the chief-hold.sh wrapper (ADR-0015: PID-1 tailnet join + pi child + stop-path teardown)");
  assert.match(code, /FM_BACKEND=herdr pi/, "the wrapper pins the herdr backend on the pi child — not an env-var hope");
  assert.ok(!/restart/i.test(text.replace(/^#.*$/gm, "")), "no auto-restart rung in the image — restart policy is the launcher's D1 call");
});

test("Dockerfile.chief: UID/GID build args exist so volume files never end up root-owned (§10)", () => {
  assert.match(text, /ARG CHIEF_UID=1000/);
  assert.match(text, /ARG CHIEF_GID=1000/);
  assert.match(code, /groupmod -o -g \$CHIEF_GID node && usermod -o -u \$CHIEF_UID/, "the base user is renamed, not added (stock-recipe parity)");
});

test("Dockerfile.chief: tailscale binaries + ts-trial baked, userspace posture, chief paths (ADR-0015, the #219 posture)", () => {
  assert.match(code, /pkgs\.tailscale\.com\/stable/, "the official static tarball");
  assert.match(code, /sha256sum -c/, "sha256-verified against the published sidecar");
  assert.match(code, /userspace-networking/, "unprivileged userspace networking — no /dev/net/tun, no NET_ADMIN, no root");
  assert.match(code, /\/home\/chief\/\.tailscale/, "TS_DIR on the chief-home volume — node identity survives re-creates (§5)");
  assert.match(code, /pidfile-guarded|PIDF=|tailscaled\.pid/, "the ts-trial pidfile guard — a second start never forks a second daemon");
  assert.match(code, /install -m 0755 .*tailscale/, "binaries installed at the fixed path before USER chief");
});

test("Dockerfile.chief: the CMD wrapper joins as pi-tui-capt-<container id>, SSH on, background + non-fatal (ADR-0015)", () => {
  assert.match(code, /pi-tui-capt-\$\(hostname\)/, "the fixed label — always pi-tui-capt-<container id>, no flag, no drift");
  assert.match(code, /--ssh/, "Tailscale SSH always-on (owner decision; the tailnet ACL governs access)");
  assert.match(code, /--accept-dns=false/, "consistent with the socks5h remote-resolution posture");
  assert.match(code, /ts_join/, "the guarded join function");
  assert.match(code, /ts_join >\/dev\/null 2>&1 &/, "the join runs in BACKGROUND — pi starts immediately, the tailnet never blocks the chief");
  assert.match(code, /degraded:/, "a failed join is NAMED in the status file (probe (e) reads it), never a crash");
  assert.match(code, /joincheck/, "ts-trial exposes machine-readable join state for probe (e) — BackendState + Self.Online, address-presence alone is weak evidence");
  assert.match(code, /timeout 6 ts-trial teardown/, "stop-path teardown is bounded (≤6s, under the launcher's 15s docker-stop backstop)");
  assert.match(code, /wait "\$pid"/, "pi runs as a CHILD and its exit status is preserved (not exec'd away)");
});

test("Dockerfile.chief: the wrapper never bakes or echoes the tailnet key (ADR-0002: it arrives as docker run env)", () => {
  assert.ok(!/^ENV TAILSCALE_AUTHKEY/m.test(text), "no key baked at build");
  assert.ok(!/^COPY .*\.env/m.test(text), "the gate file is never baked");
  assert.ok(!/set -x/.test(text), "the wrapper never traces — the injected key must not scroll into logs");
});
