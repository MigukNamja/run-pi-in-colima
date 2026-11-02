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
import { createHash } from "node:crypto";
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
  assert.match(code, /install -m 0755 "\$d\/herdr" \/usr\/local\/bin\/herdr/, "the bake copies the binary world-executable — a symlink into /root is unreachable for the chief user (the crew probe's blocker on #294)");
  assert.ok(!/ln -sf "\$d\/herdr"/.test(code), "no symlink into a root-only home — /root is mode 700, the chief user can never traverse it");
  assert.match(code, /runuser -u chief -- env HOME=\/home\/chief \/usr\/local\/bin\/herdr --version/, "the guard verifies as the chief user — root-run verification structurally misses permission defects");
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
  assert.match(lines[cmdIdx], /CMD \["\/usr\/local\/bin\/chief-hold\.sh"\]/, "the CMD is the chief-hold.sh wrapper (ADR-0015: PID-1 tailnet join + driver child + stop-path teardown)");
  assert.match(code, /FM_BACKEND=herdr \/usr\/local\/bin\/chief-rpc-driver serve/, "the payload is the rpc driver (ADR-0019 mux): tty-free, protocol-only stdout — the TUI hold is retired, and with it the §A1.7 fd-guard interim");
  assert.ok(!/pi --mode rpc <&3/.test(code), "pi no longer inherits the container's stdin — the driver spawns it with piped stdio (§A1.2/A1.8)");
  assert.ok(!/exec 3<&0/.test(code), "the fd-guard is retired with the interim — the only stdin writer is the driver, and only teardown closes it (§A1.3/A1.4.1)");
  assert.ok(!/stty/.test(code), "the stty guard retired with the pty — a line-discipline in front of JSONL is the A1.2 hazard");
  assert.equal((code.match(/chief-rpc-driver serve &/g) || []).length, 1, "exactly one driver spawn in the wrapper — no respawn loop; driver/pi exit ⇒ container exit ⇒ the heartbeat stays truthful (§A1.4.6)");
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

test("Dockerfile.chief: the crew toolchain bakes at pinned versions — the pins ARE the tracked manifest (ADR-0010 posture, #295)", () => {
  assert.match(code, /ARG GH_VERSION="2\.103\.3"/);
  assert.match(code, /ARG GH_AXI_VERSION="0\.1\.47"/);
  assert.match(code, /ARG CHROME_DEVTOOLS_AXI_VERSION="0\.1\.46"/);
  assert.match(code, /ARG TASKS_AXI_VERSION="0\.2\.6"/);
  assert.match(code, /ARG QUOTA_AXI_VERSION="0\.1\.69"/);
  assert.match(code, /ARG LAVISH_AXI_VERSION="0\.1\.96"/);
  assert.match(code, /ARG NO_MISTAKES_VERSION="1\.46\.0"/, "firstmate's bootstrap floor (fm-bootstrap.sh NO_MISTAKES_MIN) — 0.108.0 was the wrong distribution's ceiling, not a lagging pin");
  assert.match(code, /ARG TREEHOUSE_VERSION="v3\.1\.8"/);
  assert.match(code, /ARG TREEHOUSE_SHA256_AMD64="[0-9a-f]{64}"/);
  assert.match(code, /ARG TREEHOUSE_SHA256_ARM64="[0-9a-f]{64}"/);
  assert.match(code, /ARG NO_MISTAKES_TARBALL_SHA256="[0-9a-f]{64}"/);
  assert.match(code, /ARG NO_MISTAKES_CLI_SHA256_AMD64="[0-9a-f]{64}"/, "per-arch release-binary shas, matching the treehouse pattern");
  assert.match(code, /ARG NO_MISTAKES_CLI_SHA256_ARM64="[0-9a-f]{64}"/);
  assert.match(
    code,
    /npm install -g gh-axi@\$GH_AXI_VERSION chrome-devtools-axi@\$CHROME_DEVTOOLS_AXI_VERSION tasks-axi@\$TASKS_AXI_VERSION quota-axi@\$QUOTA_AXI_VERSION lavish-axi@\$LAVISH_AXI_VERSION/,
    "one npm layer, every package name@ARG — a wrong pin fails the build loudly",
  );
  assert.ok(!/npm install -g [^\n]*no-mistakes/.test(code), "npm's `no-mistakes` is the wrong distribution — jonathanong's tops out at 0.108.0 forever, and its bin would shadow the kunchenguid CLI firstmate's floor requires");
});

test("Dockerfile.chief: gh ships as a binary via the GitHub apt repository at the pinned version (no snap, no npm namesake)", () => {
  assert.match(code, /cli\.github\.com\/packages\/githubcli-archive-keyring\.gpg/, "the official keyring");
  assert.match(code, /sources\.list\.d\/github-cli\.list/, "the apt source");
  assert.match(code, /apt-get install -y git curl jq chromium gh="\$GH_VERSION"/, "apt-pinned, exactly like the tailscale tarball pin");
});

test("Dockerfile.chief: treehouse is the pinned GitHub release binary, sha256-verified per arch (not the npm namesake)", () => {
  assert.match(code, /github\.com\/kunchenguid\/treehouse\/releases\/download\/\$TREEHOUSE_VERSION/, "the release asset, not npm install treehouse");
  assert.match(code, /treehouse-\$TREEHOUSE_VERSION-linux-\$TH_ARCH\.tar\.gz/, "arch-resolved tarball (amd64/arm64)");
  assert.match(code, /sha256sum -c -/, "checksum-verified before install");
  assert.match(code, /install -m 0755 .*treehouse \/usr\/local\/bin\/treehouse/, "installed at the fixed path");
});

test("Dockerfile.chief: chromium is baked and chrome-devtools-axi is wired to launch it unprivileged (owner-confirmed bake, #295)", () => {
  assert.match(code, /apt-get install -y git curl jq chromium gh="\$GH_VERSION"/, "chromium apt-floats inside a pinned-gh layer; the resolved version lands in the manifest");
  assert.match(code, /^ENV CHROME_DEVTOOLS_AXI_EXECUTABLE_PATH=\/usr\/bin\/chromium$/m, "the axi tool launches the baked binary, not a download");
  assert.match(code, /^ENV CHROME_DEVTOOLS_AXI_CHROME_ARGS="--no-sandbox /m, "root-less chromium needs --no-sandbox — the args ride the image, not per-run flags");
  assert.match(code, /CHROMIUM_VER="\$\(chromium --version/, "the build resolves and records the chromium version");
});

test("Dockerfile.chief: the tool manifest is baked at /opt/chief-toolchain/manifest — what's in this image is answerable without exec (acceptance 3)", () => {
  for (const tool of ["chrome-devtools-axi", "chromium", "gh", "gh-axi", "lavish-axi", "no-mistakes", "quota-axi", "tasks-axi", "treehouse"]) {
    assert.ok(code.includes(`printf '${tool}\\t`), `the manifest records ${tool}`);
  }
  assert.match(code, /\} > \/opt\/chief-toolchain\/manifest/, "one tab-separated manifest, one line per tool");
});

test("Dockerfile.chief: no-mistakes is the kunchenguid distribution at firstmate's floor — release-binary CLI + the skill from the fork's source tarball (#295 trap)", () => {
  assert.match(code, /github\.com\/kunchenguid\/no-mistakes\/releases\/download\/v\$NO_MISTAKES_VERSION/, "the CLI ships as a release binary of the fork firstmate's floor is written against — the jonathanong npm package tops out at 0.108.0 and can never meet 1.46.0");
  assert.match(code, /no-mistakes-v\$NO_MISTAKES_VERSION-linux-\$NM_ARCH\.tar\.gz/, "arch-resolved release asset (amd64/arm64), the treehouse pattern");
  assert.match(code, /x86_64\) NM_ARCH=amd64; NM_CLI_SHA256="\$NO_MISTAKES_CLI_SHA256_AMD64"/, "the per-arch sha selection");
  assert.match(code, /install -m 0755 \/tmp\/no-mistakes \/usr\/local\/bin\/no-mistakes/, "real file at the fixed path, world-executable — the herdr lesson");
  assert.match(code, /runuser -u chief -- env HOME=\/home\/chief \/usr\/local\/bin\/no-mistakes --version/, "the build verifies AS the chief user — root-run verification structurally misses permission defects");
  assert.match(code, /codeload\.github\.com\/kunchenguid\/no-mistakes\/tar\.gz\/refs\/tags\/v\$NO_MISTAKES_VERSION/, "the skill comes from the same fork's source tarball");
  assert.match(code, /sha256sum -c -/, "the tarball is checksum-verified (reproducible download)");
  assert.match(code, /mkdir -p \/opt\/chief-toolchain\/skills/, "baked to /opt — the chief-home volume would shadow it on re-create");
  assert.match(code, /test -f \/opt\/chief-toolchain\/skills\/no-mistakes\/SKILL\.md/, "the skill's presence is verified at build");
  assert.match(code, /skill_sync\(\) \{/, "the CMD wrapper owns the sync");
  assert.match(
    code,
    /cp -a \/opt\/chief-toolchain\/skills\/no-mistakes \/home\/chief\/.pi\/agent\/skills\/no-mistakes/,
    "baked → FM home before pi starts (the volume shadows /home/chief, not /opt)",
  );
  assert.match(code, /'skill_sync' \\/, "the sync runs before pi launches, every container start");
});

test("Dockerfile.chief: the firstmate checkout is seeded OUTSIDE the volume path and the pin is stamped as the image LABEL (#304)", () => {
  assert.match(code, /mkdir -p \/opt\/chief-seed/, "the seed lives outside /home/chief — a populated named volume would shadow it");
  assert.match(code, /cp -a \/home\/chief\/firstmate \/opt\/chief-seed\/firstmate/, "a plain copy of the verified pinned checkout — never a second source of truth");
  assert.match(code, /chown -R "\$CHIEF_UID:\$CHIEF_GID" \/opt\/chief-seed/, "the seed is chief-owned like the checkout it restores");
  assert.match(
    code,
    /^LABEL chief\.firstmate-ref="\$\{FIRSTMATE_REF\}"$/m,
    "the baked pin, machine-readable via docker image inspect (the status probe reads the LABEL; the reconcile derives the same value from the verified seed HEAD)",
  );
});

test("Dockerfile.chief: chief-reconcile bakes as a standalone script and the CMD wrapper runs it BEFORE the rpc driver (#304)", () => {
  assert.match(code, /chmod 0755 \/usr\/local\/bin\/chief-reconcile/, "the reconciler is baked at the fixed path");
  assert.match(code, /if ! \/usr\/local\/bin\/chief-reconcile \/opt\/chief-seed\/firstmate \/home\/chief\/firstmate; then/, "the wrapper reconciles the volume checkout against the baked seed");
  const holdStart = lines.findIndex((l) => l.includes("chief-hold.sh - the chief image CMD"));
  const reconcileIdx = lines.findIndex((l) => l.includes("chief-reconcile /opt/chief-seed/firstmate"));
  const driverIdx = lines.findIndex((l) => l.includes("FM_BACKEND=herdr /usr/local/bin/chief-rpc-driver serve"));
  assert.ok(holdStart !== -1, "the wrapper block exists");
  assert.ok(reconcileIdx > holdStart && driverIdx > reconcileIdx, "the reconcile runs inside the wrapper, before the rpc driver launches");
  assert.match(code, /the checkout is unrepaired; pi not started/, "a reconcile failure exits nonzero — pi never starts on an unrepaired checkout");
  assert.match(code, /KEEP_LIST="\.tailscale pi-sessions"/, "the reconciler refuses to touch keep-list volume state (.tailscale, pi-sessions); .pi is tracked firstmate checkout content and re-seeds WITH the checkout (#307)");
  assert.doesNotMatch(code, /KEEP_LIST="\.pi/, "\.pi must never return to the keep-list: firstmate tracks .pi/extensions, so guarding it bricks every boot at the keep_guard (#307)");
  assert.match(code, /merge-base --is-ancestor/, "a clean checkout the seed cannot account for is preserved, never silently reset");
});

test("Dockerfile.chief: the rpc driver is baked COPY-wise with a load-bearing sha256 pin, and the hold launches it instead of pi (§A1.8, ADR-0019)", () => {
  const driverSrc = resolve(ROOT, "bin", "lib", "chief-rpc-driver.mjs");
  const actualSha = createHash("sha256").update(readFileSync(driverSrc)).digest("hex");
  const argMatch = code.match(/ARG CHIEF_RPC_DRIVER_SHA256="([0-9a-f]{64})"/);
  assert.ok(argMatch, "the driver's content pin exists as an ARG — the image-freshness hash reads this file, so the pin is what busts the cache on a driver edit");
  assert.equal(argMatch[1], actualSha, "the pinned sha256 equals bin/lib/chief-rpc-driver.mjs's actual content hash — a drifted pin bakes stale bytes or fails the build, never silently");
  assert.match(code, /COPY bin\/lib\/chief-rpc-driver\.mjs \/usr\/local\/bin\/chief-rpc-driver/, "the driver bakes at the fixed container path");
  assert.match(code, /printf '%s  %s\\n' "\$CHIEF_RPC_DRIVER_SHA256" \/usr\/local\/bin\/chief-rpc-driver \| sha256sum -c -/, "the build verifies the pin — drifted bytes fail the build, not the first boot");
  assert.match(code, /chmod 0755 \/usr\/local\/bin\/chief-rpc-driver/, "COPY preserves the source mode and git tracks the driver 100644 — without the chmod the bake is 0644 and the chief user's exec is EACCES (the herdr class, the 2026-11-02 acceptance blocker)");
  assert.match(code, /runuser -u chief -- env HOME=\/home\/chief \/usr\/local\/bin\/chief-rpc-driver --version/, "the build verifies AS the chief user — root-run verification structurally misses permission defects (the herdr lesson, applied to the driver this time)");
  assert.ok(code.indexOf("chmod 0755 /usr/local/bin/chief-rpc-driver") < code.indexOf("runuser -u chief -- env HOME=/home/chief /usr/local/bin/chief-rpc-driver --version"), "the chmod precedes the as-chief guard — a guard before its chmod would fail the build, and both orders would satisfy the two matchers above");
  assert.match(code, /FM_BACKEND=herdr \/usr\/local\/bin\/chief-rpc-driver serve &/, "the hold's child is the driver in serve mode — the driver owns pi's stdio (ADR-0019 mux), FM_BACKEND inherited by pi");
  assert.ok(!/exec 3<&0/.test(code) && !/exec 3<\/dev\/null/.test(code), "the §A1.7 fd-guard is retired — nobody holds the container's stdin open for pi anymore");
  assert.ok(!code.includes("pi --mode rpc <&3"), "the direct-pi hold line is gone — pi is spawned by the driver with piped stdio, never inheriting the container's stdin");
});
