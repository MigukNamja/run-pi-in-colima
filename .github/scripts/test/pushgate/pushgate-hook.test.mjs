import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withPushgateRepo, push, stubPlanner } from "./pushgate-fixtures.mjs";
import { pushFlags, pushList } from "../steplist.mjs";
test("#416: a clean push runs the comment gate, the secret scan, the assertion floor, complexity and the scoped suite, then lets the push through", () => {
  withPushgateRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`pre-push: gating origin/main\\.\\.HEAD \\(1 commit\\(s\\)\\) — ${pushList()}`));
    assert.match(r.calls, /gitleaks git --redact --log-opts [0-9a-f]{40}\.\.HEAD \./, "the scan covers exactly the pushed range");
    assert.match(r.calls, /npm run --silent complexity/, "the baseline gate runs");
    assert.match(r.out, /repowise-gate: skipped/, "the shape ratchet stays advisory about environment");
  });
});

test("#416: every gate on a clean push reports PASS, not merely a zero exit", () => {
  withPushgateRepo((repo) => {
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
  withPushgateRepo((repo) => {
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
  withPushgateRepo((repo) => {
    repo.commit("break the app suite", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n", "src/.suite-fail": "1\n" });
    const r = push(repo);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /pre-push: suite scoped — the planner scoped the suite to the touched domains/);
    assert.match(r.out, /FAIL app — bash \.github\/scripts\/suite-stub\.sh app src exited 1/, "the refusing domain is named");
    assert.match(r.out, /log {2}\S+/, "the TAP log path is named");
    assert.ok(r.out.includes(`npm run verify -- --strict ${pushFlags()}`), "the re-run command is the one the hook ran");
    assert.match(r.out, /A suite failure is a refusal, full stop/, "the refusal separates a red test from a planning escalation");
    assert.doesNotMatch(r.out, /--no-verify/, "no bypass is suggested");
  });
});

test("#644: a plan that cannot answer — an unowned path — runs the whole tree, and a red whole-tree run still blocks", () => {
  withPushgateRepo((repo) => {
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
    withPushgateRepo((repo) => {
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
  withPushgateRepo((repo) => {
    repo.commit("a global trigger", { "package.json": "{}\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withPushgateRepo((repo) => {
    repo.commit("a harness touch", { "harness/lib/probe.cjs": "x\n" });
    const r = push(repo);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: suite --all — the planner escalated to the whole tree/);
    assert.match(r.suiteCalls, /tool/, "the untouched domain ran under --all");
  });
  withPushgateRepo((repo) => {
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

test("#2193: a push of a non-HEAD branch ref blocks with a named refusal — the silent skip is gone", () => {
  withPushgateRepo((repo) => {
    repo.g(["checkout", "-q", "-b", "side"]);
    const sideSha = repo.commit("a side change", { "tool/x.mjs": "export const T = 1;\n" });
    repo.g(["checkout", "-q", "main"]);
    const fresh = push(repo, `refs/heads/side ${sideSha} refs/heads/side ${"0".repeat(40)}\n`);
    assert.equal(fresh.status, 1, fresh.out);
    assert.match(fresh.out, /pre-push: push blocked — the pushed ref refs\/heads\/side is not the checked-out branch \(HEAD\)/);
    assert.match(fresh.out, /check it out and push it, or push HEAD/);
    assert.doesNotMatch(fresh.out, /pre-push: skipped/, "a non-HEAD branch push never reads as a skip");
    assert.equal(fresh.calls, "", "the refusal replaces the silent skip — no gate ran");
    const known = push(repo, `refs/heads/side ${sideSha} refs/heads/side ${repo.g(["rev-parse", "origin/main"]).trim()}\n`);
    assert.equal(known.status, 1, known.out);
    assert.match(known.out, /the pushed ref refs\/heads\/side is not the checked-out branch \(HEAD\)/);
  });
});

test("#2193: a branch at HEAD's sha is gated like HEAD — the pushed commits are the judged ones", () => {
  withPushgateRepo((repo) => {
    repo.commit("a clean change", { "app.mjs": "export const BASE = 1;\nexport const NEXT = 2;\n" });
    const head = repo.g(["rev-parse", "HEAD"]).trim();
    repo.g(["branch", "twin", head]);
    const r = push(repo, `refs/heads/twin ${head} refs/heads/twin ${"0".repeat(40)}\n`);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pre-push: gating origin\/main\.\.HEAD \(1 commit\(s\)\)/);
    assert.doesNotMatch(r.out, /push blocked/);
  });
});

test("#650: the hook never takes an outer run's VERIFY_LOG as its log base — an inherited path truncated the host domain's live TAP mid-run", () => {
  withPushgateRepo((repo) => {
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
