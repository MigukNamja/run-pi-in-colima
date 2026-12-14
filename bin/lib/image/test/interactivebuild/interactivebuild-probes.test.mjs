import assert from "node:assert/strict";

import { after, test } from "node:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { EXPECTED_HASH, EXPECTED_MANIFEST, interactivebuildFixture, interactivebuildPhase, dockerCalls, npxCalls, readIf, seedHash, seedState } from "./interactivebuild-helpers.mjs";

const staleScenarioRepo = interactivebuildFixture();
seedHash(staleScenarioRepo, "stale-not-the-hash\n");
seedState(staleScenarioRepo, EXPECTED_MANIFEST + "\n");
const staleScenarioRun = interactivebuildPhase(staleScenarioRepo);
const staleScenario = () => ({ repo: staleScenarioRepo, r: staleScenarioRun });
after(() => {
  rmSync(staleScenarioRepo, { recursive: true, force: true });
});

test("stale hash with fresh pi-state: the phase passes and stages exactly 13 docker calls, freshness inspect then existence inspect", () => {
  const { repo, r } = staleScenario();
  const dc = dockerCalls(repo);
  assert.equal(r.status, 0, `phase failed: ${r.stderr}`);
  assert.equal(dc.length, 13, `expected freshness inspect + existence inspect + 8 probe runs + 4 stop-path calls (run/stop/inspect/rm, #225); got:\n${dc.join("\n")}`);
  assert.match(dc.slice(0, 2).join("\n"), /^docker image inspect .*\ndocker image inspect /, "1-2. freshness inspect, then post-build existence inspect");
});

test("stale hash with fresh pi-state: probes 1-4 run in the documented order — wrapper, pi version, writability, gitleaks (#497)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc[2], /^docker run --rm --entrypoint sh .*sandcastle-entrypoint\.sh/, "3. wrapper/permission probe");
  assert.match(dc[3], /^docker run --rm --entrypoint pi .*--version/, "4. pi --version probe");
  assert.match(dc[4], /^docker run --rm --entrypoint sh .*\.sandcastle-config/, "5. writability probe");
  assert.match(dc[5], /^docker run --rm --entrypoint sh .*gitleaks version/, "6. gitleaks presence + pinned-version probe (#497)");
  assert.match(dc[6], /^docker run --rm --entrypoint sh .*repowise --version/, "7. repowise presence probe (#861)");
});

test("stale hash with fresh pi-state: probes 5-7 — extensions, and the stop-path hold starts detached (#225)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc[7], /^docker run --rm --entrypoint sh .*npm\/node_modules/, "8. extensions + tools probe");
  assert.ok(!dc.some((l) => /ts-trial|tailscale/.test(l)), "no tailscale probe: the image bakes no tailscale and the sandbox joins no tailnet (#1332)");
  assert.match(dc[8], /^docker run -d --name sandcastle-hold-probe/, "9. stop-path probe: real ENTRYPOINT+CMD, detached (#225)");
});

test("stale hash with fresh pi-state: the stop-path probe stops, reads the trap's exit code, cleans up, and the pi list probe closes the sequence (#225)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.match(dc.slice(9, 11).join("\n"), /^docker stop sandcastle-hold-probe.*\ndocker inspect --format/, "10-11. stop-path probe: docker stop (the TERM the holder must trap), then the exit-code read (0 = trap fired; 137 = broken)");
  assert.match(dc[11], /^docker rm sandcastle-hold-probe/, "12. stop-path probe: cleanup");
  assert.match(dc[12], /^docker run --rm --entrypoint pi .* list/, "13. pi list probe");
});

test("stale hash with fresh pi-state: exactly one plain build through image_ensure, in the default .sandcastle context (#153, #283)", () => {
  const { repo } = staleScenario();
  const dc = dockerCalls(repo);
  assert.equal(npxCalls(repo).length, 1, "exactly one build");
  assert.ok(!npxCalls(repo)[0].includes("--dockerfile"), "the installer builds the default .sandcastle/ context — the rendered Dockerfile's COPY paths (entrypoint.sh, .pi/) are .sandcastle-relative, and --dockerfile would flip the context to the repo root (#283's regression)");
  assert.match(npxCalls(repo)[0], /docker build-image --image-name sandcastle:c4fixture/, "the tag must stay explicit through image_ensure");
  assert.ok(!dc.some((l) => /docker rmi|builder prune/.test(l)), "fresh pi-state must take the PLAIN build path (no cache defeat, #153)");
});

test("stale hash with fresh pi-state: the console narrates the probes in the documented order", () => {
  const { r } = staleScenario();
  const seq = [
    "Building image sandcastle:c4fixture",
    "Smoke test:",
    "entrypoint wrapper present, pi config dir writable, config not baked.",
    "pi runs inside the image as your UID.",
    "pi config dir is writable by the runtime user.",
    "gitleaks 8.30.1 verified in image (agent commits need no install).",
    "repowise verified in image (the health step runs in the TUI session).",
    "extensions verified in image",
    "stop-path teardown verified in image (CMD holder traps SIGTERM, exits clean).",
    "pi list inside the image:",
    "Egress note:",
  ];
  let pos = -1;
  for (const m of seq) {
    const at = r.stdout.indexOf(m, pos + 1);
    assert.ok(at > pos, `step out of order or missing: "${m}"`);
    pos = at;
  }
});

test("stale hash with fresh pi-state: the run writes the build hash and pi-state manifest last", () => {
  const { repo } = staleScenario();
  assert.equal(readIf(join(repo, ".sandcastle", ".image-build-hash")), EXPECTED_HASH + "\n");
  assert.equal(readIf(join(repo, ".sandcastle", ".pi-state")), EXPECTED_MANIFEST + "\n");
});
