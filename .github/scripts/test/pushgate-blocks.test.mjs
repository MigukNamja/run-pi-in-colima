import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, HOOK, BASH, FIXTURE_MANIFEST, fixtureBashBin, withRepo, pushEnv, push } from "./pushgate-fixtures.mjs";
test("#644: a missing node blocks as a FAIL naming the install line — a did-not-run gate outcome is a failure", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo, "", { __PATH__: `${repo.bin}:${fixtureBashBin()}:/usr/bin:/bin` });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner could not answer/, "a spawn failure selects the whole tree");
    assert.match(r.out, /FAIL suite — the step cannot run here: install node \(the suite's runtime\) and bash 4\.2\+/);
    assert.ok(!/SKIP suite/.test(r.out), "the strict run never turns a missing runtime into a skip");
  });
});

test("#644: a bash older than 4.2 blocks the suite as a FAIL naming the install line", () => {
  withRepo((repo) => {
    repo.commit("a change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const oldbash = join(repo.bin, "bash3");
    writeFileSync(oldbash, "#!/usr/bin/env bash\nprintf '3.2'\n");
    chmodSync(oldbash, 0o755);
    const r = push(repo, "", { VERIFY_SUITE_BASH: oldbash });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL suite — the step cannot run here: install node \(the suite's runtime\) and bash 4\.2\+/);
    assert.match(r.out, /install bash 4\.2\+: brew install bash \(macOS ships 3\.2 at \/bin\/bash; the tracer needs BASH_XTRACEFD\)/);
    assert.ok(!/SKIP suite/.test(r.out));
  });
});

test("#644: a missing declared dependency blocks with the hint and the one-time --only deps repair", () => {
  const manifest = structuredClone(FIXTURE_MANIFEST);
  manifest.domains.find((d) => d.name === "tool").requires = [{ path: "tool/node_modules", hint: "echo provisioning-hint" }];
  withRepo((repo) => {
    repo.commit("touch the tool", { "tool/x.mjs": "export const T = 1;\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL tool — tool\/node_modules is missing \(echo provisioning-hint\)/, "the missing path and its hint are named");
    assert.match(r.out, /bash \.github\/scripts\/verify-local\.sh --only deps/, "the one-time provisioning command is named");
    assert.match(r.out, /then push again — provisioning is a one-time act on a machine, not a per-push gate\./);
  }, { manifest });
});

test("#644, #653, #657: package.json's gate script, the hook's re-run line and GATE_STEPS agree on the eleven-step push command", () => {
  const src = readFileSync(HOOK, "utf8");
  const steps = src.match(/GATE_STEPS=\(([^)]*)\)/)[1].trim().split(/\s+/);
  assert.deepEqual(steps, ["comments", "secrets", "assertions", "padding", "docscope", "zanityledger", "agentsbudget", "ccn", "filelength", "zanity", "depgraph", "complexity", "suite", "soft"], "the hook's step list is the eleven-step push command");
  assert.ok(!steps.includes("deps"), "deps stays out of the push gate: provisioning is a one-time act, not a per-push gate");
  const gate = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.gate;
  const flags = (s) => s.match(/--only [a-z]+/g) ?? [];
  assert.deepEqual(flags(gate).map((f) => f.slice("--only ".length)), steps, "npm run gate is the push gate's exact command");
  assert.match(src, /RERUN="npm run verify -- --strict"/, "the hook seeds the re-run command it hands a blocked pusher");
  assert.match(
    src,
    /for step in "\$\{GATE_STEPS\[@\]\}"; do\n(.*\n)*?  RUN_STEPS\+=\("\$step"\)\ndone\n(.*\n)*?for step in "\$\{RUN_STEPS\[@\]\}"; do\n  ONLY\+=\(--only "\$step"\)\n  RERUN="\$RERUN --only \$step"\ndone/,
    "the re-run command is derived from GATE_STEPS through RUN_STEPS — a step list that grows must grow the re-run line with it",
  );
  assert.match(src, /echo "    \$RERUN"/, "the blocked pusher is shown the command the hook ran");
  assert.match(src, /VERIFY_BASE=/, "the hook pins one merge base for every step that reads a base");
});

test("#463: the pre-push env resolves node to the same binary the test runs under", () => {
  withRepo((repo) => {
    const r = spawnSync(BASH, ["-c", "command -v node"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: pushEnv(repo),
    });
    assert.equal(r.status, 0, `node must resolve on the gate's PATH, got: ${r.stderr}`);
    assert.equal(
      realpathSync(r.stdout.trim()),
      realpathSync(process.execPath),
      "the comment gate must run the interpreter driving this test, not a host fallback",
    );
  });
});

test("#416: a banned comment on a pushed commit blocks the push and names the fix", () => {
  withRepo((repo) => {
    repo.commit("a comment", { "app.mjs": "export const BASE = 1;\n// banned comment\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL comments/);
    assert.match(r.out, /pre-push: push blocked — one of: comments secrets assertions padding docscope zanityledger agentsbudget ccn filelength zanity depgraph complexity suite soft refused these commits/);
    assert.match(r.out, /npm run verify -- --strict --only comments/, "the human is handed the same command the hook ran");
  });
});
