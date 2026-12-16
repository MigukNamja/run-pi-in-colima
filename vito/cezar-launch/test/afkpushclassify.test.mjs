import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { repo, runShip, refuse, verdict, klass } from "./afkshipfixture.mjs";

test("a refusal naming only tool causes says so with the install line the human needs", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   took secrets 0s\n   FAIL secrets — the step cannot run here: install gitleaks: a checksummed release from https://github.com/gitleaks/gitleaks/releases (or brew install gitleaks)\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: secrets\n");
  const r = runShip(work);
  assert.equal(r.status, 3, r.stdout);
  assert.equal(klass(work), "hook");
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /^environment: .*install gitleaks: a checksummed release/);
});

test("a tool that is not the pin is an environment refusal and names the pin", () => {
  const { work } = repo();
  refuse(work, "\n== zanity\n   zanity version is 0.0.1 but vito/cezar/lib/tools.list pins 0.7.33; a different zanity can turn the whole backlog new\n   ran /usr/local/bin/zanity\n   took zanity 0s\n   FAIL zanity\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: zanity\n");
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /^environment: .*but vito\/cezar\/lib\/tools\.list pins /);
});

test("an infra-classed gate verdict is an environment refusal", () => {
  const { work } = repo();
  refuse(work, '\n== zanity\n   gate-verdict: {"gate":"zanity","status":"infra-error","reason":"zanity printed no findings array","failureClass":"infra","items":[]}\n   took 0s\n   FAIL zanity\n\n== summary\n   12 passed, 1 failed, 0 skipped\n   failed: zanity\n');
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /zanity printed no findings array/);
});

test("a code refusal beside a tool gap stays a code defect and reaches the repair budget", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   took 0s\n   FAIL secrets — the step cannot run here: install gitleaks: brew install gitleaks\n\n== suite\n   FAIL suite\n   FAIL vito/back-end — cmd exited 1 (verdict null)\n\n== summary\n   10 passed, 2 failed, 0 skipped\n   failed: secrets suite\n");
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
  assert.equal(runShip(work, "push-repairable").status, 0);
});

test("a gate verdict classing its own failure as code stays a code defect", () => {
  const { work } = repo();
  refuse(work, '\n== zanity\n   gate-verdict: {"gate":"zanity","status":"fail","reason":"3 new finding(s)","failureClass":"code","items":[]}\n   took 1s\n   FAIL zanity\n\n== summary\n   12 passed, 1 failed, 0 skipped\n   failed: zanity\n');
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
});

test("a step whose own output echoes the emitter line is still a code failure", () => {
  const { work } = repo();
  refuse(work, "\n== suite\nnot ok 3 a fixture that carries the emitter line\n  error: |-\n   FAIL suite — the step cannot run here: install gitleaks\n   took suite 9s\n   FAIL suite\n\n== summary\n   11 passed, 1 failed, 0 skipped\n   failed: suite\n");
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 1, v.line);
  assert.match(v.line, /^not environment: /);
});

test("an approved re-push that lands but opens no PR is never read as an environment refusal", () => {
  const { work } = repo();
  refuse(work, "\n== secrets\n   FAIL secrets — the step cannot run here: install gitleaks: a checksummed release\n\n== summary\n   0 passed, 1 failed, 0 skipped\n");
  assert.equal(runShip(work).status, 3);
  assert.equal(verdict(work).status, 0);
  writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(work, "bin", "gh"), "#!/bin/sh\n[ \"$2\" = create ] && exit 1\nexit 0\n", { mode: 0o755 });
  const again = runShip(work);
  assert.equal(again.status, 1, again.stdout + again.stderr);
  assert.match(again.stdout, /gh pr create failed/);
  assert.match(verdict(work).line, /^not environment: the push failed as unclassified/);
});

test("a refusal with no refused-push output, or a class other than hook, is not an environment refusal", () => {
  const { work } = repo();
  writeFileSync(join(work, "tmp", "push.class"), "hook");
  assert.match(verdict(work).line, /^not environment: no refused-push output/);
  const { work: moved } = repo();
  writeFileSync(join(moved, "tmp", "push.class"), "lease");
  assert.match(verdict(moved).line, /^not environment: the push failed as lease/);
  assert.match(verdict(repo().work).line, /^not environment: the push failed as unclassified/);
});

test("ship.sh and afk-run read one capability line as one thing", async () => {
  const { classifyBaselineAttempt } = await import("../../../afk-run/src/afkq/afkq-baselineparse.mjs");
  const { work } = repo();
  const out = "\n== canary\n   took 4s\n   FAIL canary — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh)\n\n== summary\n   0 passed, 1 failed, 0 skipped\n   failed: canary\n";
  assert.equal(classifyBaselineAttempt({ status: 1, output: out }).kind, "capability");
  refuse(work, out);
  assert.equal(runShip(work).status, 3);
  const v = verdict(work);
  assert.equal(v.status, 0, v.line);
  assert.match(v.line, /rebuild the image: bin\/afk\.sh/);
});

