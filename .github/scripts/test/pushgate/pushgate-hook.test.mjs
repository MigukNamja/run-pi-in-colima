import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withRepo, push, stubPlanner } from "./pushgate-fixtures.mjs";
test("#416: a clean push runs the comment gate, the secret scan, the assertion floor, complexity and the scoped suite, then lets the push through", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: gating origin\/main\.\.HEAD \(1 commit\(s\)\) — comments secrets assertions padding docscope zanityledger agentsbudget ccn filelength zanity depgraph complexity suite soft/);
    assert.match(r.calls, /gitleaks git --redact --log-opts [0-9a-f]{40}\.\.HEAD \./, "the scan covers exactly the pushed range");
    assert.match(r.calls, /npm run --silent complexity/, "the baseline gate runs");
    assert.match(r.out, /repowise-gate: skipped/, "the shape ratchet stays advisory about environment");
  });
});

test("#416: every gate on a clean push reports PASS, not merely a zero exit", () => {
  withRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.match(r.out, /PASS comments/);
    assert.match(r.out, /PASS secrets/);
    assert.match(r.out, /PASS assertions/);
    assert.match(r.out, /PASS filelength/);
    assert.match(r.out, /PASS complexity/);
    assert.match(r.out, /PASS suite/);
  });
});

test("#644: a one-domain diff stays scoped — the real planner answers scoped, the untouched domain's suite never runs", () => {
  withRepo((repo) => {
    repo.commit("a tool change", { "tool/x.mjs": "export const T = 1;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite scoped — the planner scoped the suite to the touched domains/);
    assert.match(r.out, /PASS suite/);
    assert.match(r.out, /plan: domains: plan --fallback-all — no global trigger and no harness path is touched/, "the planner's reason is forwarded");
    assert.match(r.suiteCalls, /tool/, "the touched domain's suite ran");
    assert.doesNotMatch(r.suiteCalls, /app|host/, "an untouched domain's suite must not run at push");
  });
});

test("#644: a failing domain in a scoped run blocks the push and names the domain, its log and the re-run command", () => {
  withRepo((repo) => {
    repo.commit("break the app suite", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n", "src/.suite-fail": "1\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /pre-push: suite scoped — the planner scoped the suite to the touched domains/);
    assert.match(r.out, /FAIL app — bash \.github\/scripts\/suite-stub\.sh app src exited 1/, "the refusing domain is named");
    assert.match(r.out, /log {2}\S+/, "the TAP log path is named");
    assert.match(r.out, /npm run verify -- --strict --only comments --only secrets --only assertions --only padding --only docscope --only zanityledger --only agentsbudget --only ccn --only filelength --only zanity --only depgraph --only complexity --only suite/, "the re-run command is the one the hook ran");
    assert.match(r.out, /A suite failure is a refusal, full stop/, "the refusal separates a red test from a planning escalation");
    assert.doesNotMatch(r.out, /--no-verify/, "no bypass is suggested");
  });
});

test("#644: a plan that cannot answer — an unowned path — runs the whole tree, and a red whole-tree run still blocks", () => {
  withRepo((repo) => {
    repo.commit("an unowned file and a broken tool suite", { "mystery.txt": "x\n", "tool/.suite-fail": "1\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /plan: domains: no domain owns mystery\.txt/, "the planner's reason is forwarded");
    assert.match(r.out, /pre-push: suite --all — the planner could not answer/);
    assert.match(r.suiteCalls, /tool/, "--all runs the untouched domain too");
    assert.match(r.out, /FAIL tool/, "a red run blocks no matter how it was selected");
    assert.match(r.out, /The suite ran the whole tree \(--all — the planner could not answer\) and still refused: the failure is real\./);
  });
});

test("#644: a zero-exit planner answer that is not exactly the token runs the whole tree — empty, extra line, unknown token", () => {
  for (const [name, stdout] of [["empty", ""], ["an extra line", "scoped\nextra\n"], ["an unknown token", "maybe\n"]]) {
    withRepo((repo) => {
      stubPlanner(repo);
      repo.commit("a scoped change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
      const r = push(repo, "", { FAKE_PLAN_OUT: stdout, FAKE_PLAN_RC: "0" });
      assert.equal(r.status, 0, `${name}: ${r.out}`);
      assert.match(r.out, /pre-push: suite --all/, `${name}: a malformed answer must select the whole tree`);
      assert.match(r.suiteCalls, /tool/, `${name}: the whole tree ran, untouched domain included`);
    });
  }
});

test("#644: every escalation trigger selects the whole tree — a global trigger, the suite's own harness, a missing merge base", () => {
  withRepo((repo) => {
    repo.commit("a global trigger", { "package.json": "{}\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withRepo((repo) => {
    repo.commit("a harness touch", { "harness/lib/probe.cjs": "x\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withRepo((repo) => {
    repo.commit("a scoped change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const orphan = spawnSync("git", ["commit-tree", repo.g(["rev-parse", "HEAD^{tree}"]).trim(), "-m", "orphan root"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    assert.equal(orphan.status, 0, orphan.stderr);
    repo.g(["update-ref", "refs/remotes/origin/main", orphan.stdout.trim()]);
    const r = push(repo);
    assert.match(r.out, /pre-push: suite --all — no merge base with origin\/main resolves — the whole tree runs/);
    assert.match(r.suiteCalls, /tool/, "the whole tree ran despite the unresolvable base");
    assert.equal(r.status, 1, r.out, "the comment gate cannot resolve the range either — the push refuses fail-closed");
  });
});

test("#650: the hook never takes an outer run's VERIFY_LOG as its log base — an inherited path truncated the host domain's live TAP mid-run", () => {
  withRepo((repo) => {
    const scratch = mkdtempSync(join(tmpdir(), "pushgate-outer-"));
    const log = join(scratch, "verify-local.log");
    const outer = "SENTINEL OUTER TAP BODY\n# tests 1\n# pass 1\n";
    writeFileSync(`${log}.host-0.log`, outer);
    repo.commit("a global trigger", { "package.json": "{}\n" });
    const r = push(repo, "", { VERIFY_LOG: log });
    assert.equal(r.status, 0, r.out);
    assert.match(r.suiteCalls, /host/, "the whole tree ran, the host fixture suite included");
    assert.equal(readFileSync(`${log}.host-0.log`, "utf8"), outer, "the outer run's per-domain log survives the hook's run byte for byte");
    assert.deepEqual(readdirSync(scratch), ["verify-local.log.host-0.log"], "the hook's run writes no log beside the outer run's");
    rmSync(scratch, { recursive: true, force: true });
  });
});
