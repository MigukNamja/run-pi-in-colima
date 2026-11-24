import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, GOLDEN, TPL, fixtureRepo, runPhase, readBucket } from "../../../harness/lib/afkslicefixture.mjs";

test("#127: Dockerfile.afk renders byte-identical to the frozen golden — the unification proof", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const df = readFileSync(join(repo, ".sandcastle", "Dockerfile.afk"));
    assert.ok(df.equals(readFileSync(GOLDEN)), "rendered Dockerfile.afk drifted from the frozen golden (the old inline assembly's output)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#611: a repo with no front end renders no front-end bake stage — the installer provisions it, so it cannot COPY a path the repo never had", () => {
  const repo = fixtureRepo({ frontEnd: false });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `the phase must provision a front-end-less repo: ${r.stderr}`);
    const df = readFileSync(join(repo, ".sandcastle", "Dockerfile.afk"), "utf8");
    assert.doesNotMatch(df, /vito\/front-end/, "a front-end-less repo's Dockerfile must name no vito/front-end path — docker COPY fails the whole provisioning on a missing source");
    assert.doesNotMatch(df, /fe-bake|\.vito-front-end-lockfile-sha256/, "the bake stage's RUN, scratch dir and marker all leave with the stage");
    assert.match(df, /^RUN npm install -g @earendil-works\/pi-coding-agent@9\.9\.9$/m, "the rest of the render stands");
    assert.match(df, /^RUN mkdir -p \/home\/agent\/\.pi\/agent /m, "the instructions after the stage stand");
    assert.doesNotMatch(df, /__[A-Z_]+__/, "no placeholder may survive the front-end-less render");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#127: the tpl renders to the golden through the frozen pin value (render path parity)", () => {
  const out = join(tmpdir(), "afkslice-parity-" + process.pid + ".rendered");
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "render.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "image", "pimirror.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"))} && render_template "${out.replace(/"/g, '\\\"')}" "${TPL.replace(/"/g, '\\\"')}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values) && pimirror_stamp_append "${out.replace(/"/g, '\\\"')}" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`],
    { encoding: "utf8" },
  );
  try {
    assert.equal(r.status, 0, `render failed: ${r.stderr}`);
    assert.ok(readFileSync(out).equals(readFileSync(GOLDEN)), "Dockerfile.afk.tpl rendered through the frozen pin must equal the golden");
  } finally {
    rmSync(out, { force: true });
  }
});

test("#159 fresh-repo init: the phase renders .sandcastle/entrypoint.sh itself before hashing/building with it", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed on a fresh repo (no pre-existing entrypoint.sh): ${r.stderr}`);
    const epi = join(repo, ".sandcastle", "entrypoint.sh");
    assert.ok(existsSync(epi), "the phase must render .sandcastle/entrypoint.sh (hash input + Dockerfile.afk COPY source)");
    const parity = join(tmpdir(), "afkslice-epi-parity-" + process.pid + ".rendered");
    const rr = spawnSync(
      "bash",
      ["-c", `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "render.sh"))} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && render_template "${parity.replace(/"/g, '\\\"')}" "${resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl").replace(/"/g, '\\\"')}" $(seam_entrypoint_render_values)`],
      { encoding: "utf8" },
    );
    try {
      assert.equal(rr.status, 0, `entrypoint parity render failed: ${rr.stderr}`);
      assert.ok(readFileSync(epi).equals(readFileSync(parity)),
        "rendered entrypoint.sh must equal the contract-rendered template's bytes — the interactive slice re-renders the same template later, so the hash input must not move");
    } finally {
      rmSync(parity, { force: true });
    }
    assert.ok(statSync(epi).mode & 0o111, "the rendered entrypoint.sh must be executable (parity with the interactive slice's chmod 0755)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#160 instance: --skip-build + existing image + unchanged hash exits 0, not 1 (silent set-e death)", () => {
  const repo = fixtureRepo();
  try {
    const first = runPhase(repo);
    assert.equal(first.r.status, 0, `first pass must succeed: ${first.r.stderr}`);
    writeFileSync(join(repo, "stub", "docker"),
      '#!/bin/sh\nprintf \'%s\\n\' "$*" >> docker-calls.txt\n[ "$1" = image ] && [ "$2" = inspect ] && exit 0\nexit 1\n');
    chmodSync(join(repo, "stub", "docker"), 0o755);
    spawnSync("bash", ["-c",
      "cat .sandcastle/Dockerfile.afk .sandcastle/entrypoint.sh | shasum -a 256 | awk '{print $1}' > .sandcastle/.image-build-hash-afk"],
      { cwd: repo });
    const second = runPhase(repo);
    assert.equal(second.r.status, 0,
      "re-run with existing image + unchanged hash must exit 0 (pre-fix the phase returned 1 via the trailing [[ ]] && warn)");
    const calls = readFileSync(join(repo, "docker-calls.txt"), "utf8");
    assert.match(calls, /image inspect/, "the skip-build branch must be the one taken (image inspected)");
    assert.doesNotMatch(calls, /\bbuild\b/, "no build may be attempted — a build call here means the hash drifted and the test is covering the wrong branch");
    const noWarn = readBucket(readFileSync(join(repo, "buckets.txt"), "utf8"), "warn_calls");
    assert.ok(!noWarn.includes("changed but --skip-build"),
      "unchanged hash must take the false arm — no skip-build warn");
    spawnSync("bash", ["-c", "echo deadbeef > .sandcastle/.image-build-hash-afk"], { cwd: repo });
    const third = runPhase(repo);
    assert.equal(third.r.status, 0, "drifted hash under --skip-build must still exit 0 (warn arm, not a set-e death)");
    const drifted = readBucket(readFileSync(join(repo, "buckets.txt"), "utf8"), "warn_calls");
    assert.match(drifted, /changed but --skip-build/,
      "drifted hash must fire the warn arm — otherwise this test is not on the skip-build path at all");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

