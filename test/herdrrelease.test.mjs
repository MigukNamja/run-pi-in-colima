// Seam: `bin/tui.sh` Herdr release-on-exit (issue #42, M2).
// The launcher runs under `set -euo pipefail` and releases its Herdr agent
// (herdr pane release-agent …) only on the line AFTER the TUI command: a TUI
// that exits non-zero (crash, agent error) trips set -e and the release is
// skipped — the pane stays classified busy until Herdr's backup cleanup.
// The real ctrl+c path already survives (trap ':' INT + bash's INT
// special-case) and must not regress.
//
// Spec, independent of the implementation:
//   - the release call runs on EVERY exit path of the TUI command: clean
//     exit 0, non-zero exit, and ctrl+c (SIGINT to the launcher's process
//     group);
//   - the release call is fail-open: its own failure never changes the
//     launcher's outcome;
//   - the launcher's exit status still reflects the TUI's outcome;
//   - the release arguments stay exactly as issued by #20 (pane id, source
//     custom:pi-colima, agent pi, shell seq > any bridge ms seq).
//
// Tests stub `herdr` on PATH (records invocations to HERDR_LOG) and stub the
// TUI runner — offline, no docker, no live provisioning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const TUI_SH = resolve(import.meta.dirname, "..", "bin", "tui.sh");
const TPL_TUI = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.sh.tpl");
const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "herdrrelease.sh");

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "herdrrelease-"));
  mkdirSync(join(dir, "bin-stub"));
  // herdr stub: log full argv (one line per invocation), optionally fail.
  writeFileSync(
    join(dir, "bin-stub", "herdr"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$HERDR_LOG"',
      'if [ -n "${HERDR_FAIL:-}" ] && [ "$1" = "pane" ]; then exit 1; fi',
      "exit 0",
    ].join("\n"),
  );
  chmodSync(join(dir, "bin-stub", "herdr"), 0o755);
  return dir;
}

// Runs the seam exactly like bin/tui.sh does: set -euo pipefail context,
// herdr stub on PATH, the function call as the shell's last command so its
// return value is the launcher's exit status.
function runRelease(dir, { stub, args = [], extraEnv = {} }) {
  return spawnSync(
    "bash",
    ["-ec", `source "$LIB" && run_with_herdr_release "$PANE" "$STUB" ${args.map((a) => JSON.stringify(a)).join(" ")}`],
    {
      encoding: "utf8",
      cwd: dir,
      env: {
        ...process.env,
        LIB,
        PANE: "pane-42",
        STUB: stub,
        PATH: `${join(dir, "bin-stub")}:${process.env.PATH}`,
        HERDR_LOG: join(dir, "herdr.log"),
        ...extraEnv,
      },
    },
  );
}

function releaseCalls(dir) {
  const log = join(dir, "herdr.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
}

const exitStub = (dir, code) => {
  const p = join(dir, `exit-${code}.sh`);
  writeFileSync(p, `#!/usr/bin/env bash\nexit ${code}\n`);
  chmodSync(p, 0o755);
  return p;
};

test("seam exists: bin/lib/herdrrelease.sh with run_with_herdr_release", () => {
  assert.ok(existsSync(LIB), "bin/lib/herdrrelease.sh must exist");
  const src = readFileSync(LIB, "utf8");
  assert.match(src, /run_with_herdr_release\(\)/, "the seam function must be defined");
  assert.match(src, /trap ':' INT/, "the launcher must keep surviving SIGINT (ctrl+c path, #20)");
});

test("non-zero TUI exit still triggers the release call (M2)", () => {
  const dir = sandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 1) });
    const calls = releaseCalls(dir);
    assert.equal(calls.length, 1, `release must run exactly once on a non-zero TUI exit; saw: ${JSON.stringify(calls)}`);
    assert.match(calls[0], /pane release-agent pane-42 --source custom:pi-colima --agent pi --seq /);
    assert.equal(r.status, 1, "launcher exit status must reflect the TUI's non-zero outcome");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean TUI exit releases too, with exit status 0", () => {
  const dir = sandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 0) });
    assert.equal(releaseCalls(dir).length, 1, "release must run on a clean exit as before");
    assert.equal(r.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post-signal-style exit (130) releases and propagates 130", () => {
  const dir = sandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 130) });
    assert.equal(releaseCalls(dir).length, 1, "release must run when the TUI dies signal-style (128+n)");
    assert.equal(r.status, 130, "the TUI's signal-style status must propagate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release failure is fail-open: the TUI's outcome still wins", () => {
  const dir = sandbox();
  try {
    const r = runRelease(dir, { stub: exitStub(dir, 7), extraEnv: { HERDR_FAIL: "1" } });
    assert.equal(r.status, 7, "a failing herdr release must not mask the TUI's exit status");
    assert.equal(releaseCalls(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release seq stays in the shell seq space (> any bridge ms seq)", () => {
  const dir = sandbox();
  try {
    runRelease(dir, { stub: exitStub(dir, 0) });
    const m = releaseCalls(dir)[0].match(/--seq (\d+)/);
    assert.ok(m, "release must carry --seq");
    const seq = Number(m[1]);
    assert.equal(seq % 1000, 0, "shell seq = (epoch_s + 1) * 1000 — a multiple of 1000 (bridge Date.now() ms seqs essentially never are)");
    assert.ok(seq > Date.now() - 60_000, "seq must exceed bridge Date.now() ms seqs for the same source");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("real ctrl+c: SIGINT to the launcher's process group still releases (rc 130 propagates)", async () => {
  const dir = sandbox();
  try {
    // Runner stub that behaves like the real TUI on ctrl+c: no INT trap, so
    // the group-wide SIGINT kills it (130). It signals readiness first.
    const stub = join(dir, "tui-like.sh");
    writeFileSync(stub, '#!/usr/bin/env bash\n: "${READY:?}"\nprintf ready > "$READY"\nexec sleep 30\n');
    chmodSync(stub, 0o755);
    // Driver = stand-in for bin/tui.sh: -e context, lib sourced, seam call last.
    const driver = [
      "set -euo pipefail",
      `source "${LIB}"`,
      `run_with_herdr_release pane-42 "${stub}"`,
    ].join("\n");
    const ready = join(dir, "ready");
    const env = {
      ...process.env,
      READY: ready,
      PATH: `${join(dir, "bin-stub")}:${process.env.PATH}`,
      HERDR_LOG: join(dir, "herdr.log"),
    };
    const child = spawn("bash", ["-c", driver], { detached: true, env, stdio: "ignore" });
    try {
      // Wait until the runner stub is actually running before INT — mirrors
      // ctrl+c during a live TUI session (never during startup).
      for (let i = 0; i < 100 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(existsSync(ready), "runner stub never became ready");
      process.kill(-child.pid, "SIGINT");
      const code = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("driver did not exit after SIGINT")), 15_000);
        child.on("exit", (c) => { clearTimeout(t); res(c); });
      });
      assert.equal(releaseCalls(dir).length, 1, "SIGINT ctrl+c teardown must still release the agent");
      assert.equal(code, 130, "the launcher's status must reflect the SIGINT-killed TUI (128+2)");
    } finally {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bin/tui.sh (live + template, in lockstep) wires the seam; plain exec path unchanged", () => {
  const live = readFileSync(TUI_SH, "utf8");
  const tpl = readFileSync(TPL_TUI, "utf8");
  // #90: the template's required-key list is a render-time placeholder baked
  // from the parse owner — live must equal the template RENDERED with the
  // names bin/lib/providerkeys.sh derives from this repo's own models.json.
  // #138: models.json is machine-local, so the committed fixture is the leg a
  // fresh clone (and CI) runs; both are rendered where both exist.
  const root = resolve(import.meta.dirname, "..");
  const modelsFiles = [".sandcastle/models.json", "test/fixtures/models.json"].filter((p) => existsSync(join(root, p)));
  assert.ok(modelsFiles.length > 0, "no models.json to render from — the committed fixture must exist");
  for (const models of modelsFiles) {
    const rendered = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'cd "$1"\n' +
        'source bin/lib/render.sh\n' +
        'source bin/lib/sentences.sh\n' +
        'source bin/lib/providerkeys.sh\n' +
        'pk_parse "$2"\n' +
        '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$2 is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
        'tmp="$(mktemp)"\n' +
        'render_template "$tmp" "$4" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
        'cat "$tmp"; rm -f "$tmp"\n',
        "lockstep", root, models, TUI_SH, TPL_TUI,
      ],
      { encoding: "utf8" },
    );
    assert.equal(rendered.status, 0, `render failed (${models}): ${rendered.stderr}`);
    assert.equal(rendered.stdout, live, `live bin/tui.sh must stay byte-identical to its template rendered from ${models}`);
  }

  assert.match(live, /source bin\/lib\/herdrrelease\.sh/, "tui.sh must source the release seam");
  assert.match(live, /run_with_herdr_release "\$HERDR_PANE_ID" npx --yes tsx \.sandcastle\/tui\.mts/, "the Herdr branch must run the TUI through the seam");
  assert.match(live, /exec npx --yes tsx \.sandcastle\/tui\.mts/, "non-Herdr runs keep the plain exec");

  // The old buggy shape is gone from both copies: release no longer sits on
  // the line after an unguarded TUI command.
  assert.ok(!live.includes("herdr pane release-agent"), "tui.sh must not inline the release call anymore (it lives in the seam)");
  assert.ok(!tpl.includes("herdr pane release-agent"), "template must not inline the release call anymore");

  assert.match(
    // #127: the ship step moved into the AFK phase module; #152 C1: it is
    // shipmanifest_ship iterating the single-owner list (coverage pinned in
    // test/shippedmanifest.test.mjs).
    readFileSync(PHASE, "utf8"),
    /shipmanifest_ship "\$SCRIPT_DIR"/,
    "the installer must ship the seam into provisioned repos (next to envcheck.sh, #39; by the AFK phase via the shipped-set module)",
  );
});
