import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMOKE, REPROVISION } from "../../harness/lib/e2esmokepaths.mjs";
import { spawnBackstopMs } from "../../harness/lib/spawnbackstop.mjs";

test("the docker-absent skip path is real: scrubbed PATH → named reason, exit 0 — on every host", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [SMOKE], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { PATH: empty, HOME: tmpdir() },
    });
    assert.equal(r.status, 0, `the skip path must exit 0; stderr: ${r.stderr}`);
    assert.match(r.stdout ?? "", /skip: docker unavailable \(CLI or daemon\)/, "the named reason, rendered");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the gate's docker-absent path is a named failure: scrubbed PATH + RPI_E2E=1 → exit 1, never a skip (#543)", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-gate-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [SMOKE], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { PATH: empty, HOME: tmpdir(), RPI_E2E: "1" },
    });
    assert.equal(r.status, 1, `the gate path must fail, not skip; stderr: ${r.stderr}`);
    assert.match(r.stderr ?? "", /docker unavailable \(CLI or daemon\)/, "the named cause");
    assert.match(r.stderr ?? "", /did-not-run outcome is a failure, never a skip/, "the rule the refusal enforces");
    assert.ok(!(r.stdout ?? "").includes("skip:"), "no skip line rides the gate path — a skip there would read as a pass");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the re-provision scenario's docker-absent path: chain env present + scrubbed PATH → named skip, exit 0", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-repro-nodocker-"));
  try {
    const r = spawnSync("/bin/bash", [REPROVISION], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: {
        PATH: empty,
        HOME: tmpdir(),
        E2E_FIXTURE: empty,
        E2E_HOME: empty,
        E2E_PROXY_STORE_DIR: empty,
        E2E_IMG_TUI: "sandcastle:e2e",
        E2E_IMG_AFK: "sandcastle:e2e-afk",
      },
    });
    assert.equal(r.status, 0, `the scenario's skip path must exit 0; stderr: ${r.stderr}`);
    assert.match(r.stdout ?? "", /skip: docker unavailable/, "the named skip, rendered (the #191 pattern)");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the re-provision scenario without the chain env is a named failure, exit 1 — never a skip", () => {
  const empty = mkdtempSync(join(tmpdir(), "e2esmoke-repro-noenv-"));
  try {
    const r = spawnSync("/bin/bash", [REPROVISION], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { PATH: empty, HOME: tmpdir() },
    });
    assert.equal(r.status, 1, `a missing chain variable is a failure, exit 1; stderr: ${r.stderr}`);
    assert.match(r.stderr ?? "", /E2E_FIXTURE is empty/, "the missing variable, named");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the pin mechanism: docker resolution under a throwaway HOME dies unpinned and is rescued by the caller's config dir", () => {
  const work = mkdtempSync(join(tmpdir(), "e2esmoke-dockercfg-"));
  try {
    const realHome = join(work, "realhome");
    const throwaway = join(work, "throwaway");
    mkdirSync(join(realHome, ".docker", "contexts"), { recursive: true });
    mkdirSync(throwaway, { recursive: true });
    writeFileSync(join(realHome, ".docker", "config.json"), JSON.stringify({ currentContext: "colima" }));
    const bin = join(work, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "docker"),
      [
        "#!/usr/bin/env bash",
        'cfg="${DOCKER_CONFIG:-$HOME/.docker}"',
        '[ -f "$cfg/config.json" ] && grep -q currentContext "$cfg/config.json" 2>/dev/null || exit 1',
        '[ "$1" = info ] && exit 0',
        "exit 42",
      ].join("\n"),
    );
    chmodSync(join(bin, "docker"), 0o755);
    const env = (extra) => ({ PATH: `${bin}:/usr/bin:/bin`, ...extra });
    const unpinned = spawnSync("docker", ["info"], {
      env: env({ HOME: throwaway }),
      encoding: "utf8",
    });
    assert.ok(unpinned.status !== 0, "unpinned: the throwaway HOME hides the context store — docker info fails on a healthy daemon (the reported bug's mechanism)");
    const pinned = spawnSync(
      "/bin/bash",
      ["-c", 'pin="${DOCKER_CONFIG:-$HOME/.docker}"; DOCKER_CONFIG="$pin" HOME="$tw" docker info', "e2esmoke-dockercfg"],
      {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: realHome, tw: throwaway },
        encoding: "utf8",
      },
    );
    assert.equal(pinned.status, 0, `the caller's config dir, computed before the swap and handed through, resolves the context; stderr: ${pinned.stderr}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
