import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { render, verdict, zanityVerdict, zanityProdVerdict } from "../gateverdict.mjs";

const CLI = resolve(import.meta.dirname, "../gateverdict.mjs");
const finding = (i, classification) => ({ path: `f${i}.mjs`, line: i, severity: "warning", rule: "r", message: "m", fix: "x", classification });

test("a baseline of 30 existing findings and one new one yields exactly the new one", () => {
  const findings = Array.from({ length: 30 }, (_, i) => finding(i, "existing"));
  findings.push(finding(99, "new"));
  const v = zanityVerdict({ findings });
  assert.equal(v.status, "fail");
  assert.equal(v.failureClass, "code");
  assert.deepEqual(v.items.map((i) => i.path), ["f99.mjs"]);
});

test("only existing findings is a pass and unreadable output is an infra error", () => {
  assert.equal(zanityVerdict({ findings: [finding(1, "existing")] }).status, "pass");
  assert.equal(zanityVerdict({}).status, "infra-error");
});

test("a skip or infra error without a reason is refused and an unknown status is refused", () => {
  assert.throws(() => verdict({ gate: "g", status: "skip" }), /needs a reason/);
  assert.throws(() => verdict({ gate: "g", status: "maybe" }), /not one of/);
  assert.equal(verdict({ gate: "g", status: "skip", reason: "no server" }).status, "skip");
});

test("the zero-tolerance layer refuses an error and nothing else, and takes the envelope only", () => {
  const errors = [
    { path: "a.mjs", line: 3, severity: "error", rule: "assertion-density", message: "m", fix: "x" },
    { path: "b.mjs", line: 7, severity: "warning", rule: "recursion", message: "m", fix: "x" },
  ];
  const fail = zanityProdVerdict({ schema_version: 1, findings: errors }, 1);
  assert.equal(fail.status, "fail");
  assert.equal(fail.failureClass, "code");
  assert.deepEqual(fail.items.map((i) => i.rule), ["assertion-density"], "a warning is not this layer's to refuse");
  assert.equal(zanityProdVerdict({ findings: [] }, 1).status, "infra-error", "a run that failed and reported no error is a disagreement between the tool and its report, never a pass");
  assert.equal(zanityProdVerdict({ findings: [] }, 0).status, "pass", "a clean report from a run that did not fail is a pass");
  assert.equal(zanityProdVerdict([], 1).status, "infra-error", "only the cli wraps the bare list zanity prints without a baseline");
  assert.equal(zanityVerdict({ findings: [finding(1, "existing")] }).status, "pass", "the baseline layer reads no new finding as a pass");
  assert.equal(zanityProdVerdict({ schema_version: 1 }, 1).status, "infra-error");
});

test("the cli prints one verdict line from stdin and exits 1 on a new finding", () => {
  const input = JSON.stringify({ findings: [finding(1, "existing"), finding(2, "new")] });
  const r = spawnSync("node", [CLI, "zanity"], { input, encoding: "utf8" });
  assert.equal(r.status, 1);
  const v = JSON.parse(r.stdout.replace(/^gate-verdict: /, ""));
  assert.equal(v.items.length, 1);
});

test("the cli reads zanity-prod from stdin, wraps the bare list zanity prints without a baseline, and names the error it refused", () => {
  const input = JSON.stringify([{ path: "a.mjs", line: 3, severity: "error", rule: "assertion-density", message: "m", fix: "x" }]);
  const r = spawnSync("node", [CLI, "zanity-prod", "1"], { input, encoding: "utf8" });
  assert.equal(r.status, 1);
  const v = JSON.parse(r.stdout.replace(/^gate-verdict: /, ""));
  assert.equal(v.reason, "1 --production error(s), which no baseline entry covers");
  assert.deepEqual(v.items.map((i) => i.path), ["a.mjs"]);
});

const skipLine = render(verdict({ gate: "zanityledger", status: "skip", reason: "infer did not answer" }));
const passLine = render(verdict({ gate: "zanityledger", status: "pass" }));

const withLog = (body, fn) => {
  const dir = mkdtempSync(join(tmpdir(), "gateverdict-cli-"));
  try {
    const log = join(dir, "gate.log");
    if (body !== null) writeFileSync(log, body);
    return fn(log);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("#2214: --reason prints the reason of the last well-formed verdict line, and ignores every other line", () => {
  withLog(`noise\n${passLine}\n${skipLine}\nmore noise\n`, (log) => {
    const r = spawnSync("node", [CLI, "--reason", log], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "infer did not answer");
  });
  withLog(`${skipLine}\n${passLine}\n`, (log) => {
    const r = spawnSync("node", [CLI, "--reason", log], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "", "the last well-formed line wins, and a pass carries no reason");
  });
  withLog("no verdict line here\n", (log) => {
    const r = spawnSync("node", [CLI, "--reason", log], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });
});

test("#2214: --is-skip exits 0 on a last skip verdict, 1 on any other last line or no verdict line", () => {
  withLog(`${passLine}\n${skipLine}\n`, (log) => {
    assert.equal(spawnSync("node", [CLI, "--is-skip", log], { encoding: "utf8" }).status, 0);
  });
  withLog(`${skipLine}\n${passLine}\n`, (log) => {
    assert.equal(spawnSync("node", [CLI, "--is-skip", log], { encoding: "utf8" }).status, 1, "the last well-formed line wins");
  });
  withLog("no verdict line here\n", (log) => {
    assert.equal(spawnSync("node", [CLI, "--is-skip", log], { encoding: "utf8" }).status, 1);
  });
});

test("#2214: both read modes exit 2 on a missing file, an unparsable verdict line or an unknown status", () => {
  const missing = join(tmpdir(), "gateverdict-missing-log-2214.log");
  const badJson = "gate-verdict: {not json\n";
  const badStatus = 'gate-verdict: {"gate":"g","status":"maybe","reason":"x"}\n';
  for (const mode of ["--reason", "--is-skip"]) {
    for (const body of [null, badJson, badStatus]) {
      const r = withLog(body, (log) => spawnSync("node", [CLI, mode, body === null ? missing : log], { encoding: "utf8" }));
      assert.equal(r.status, 2, `${mode} on ${JSON.stringify(body)} must refuse, never read, got ${r.status}: ${r.stdout}${r.stderr}`);
    }
  }
});

test("#2214: an unparsable verdict line is fatal wherever it sits — a valid skip beside it does not rescue the read", () => {
  for (const body of [`gate-verdict: {not json\n${skipLine}\n`, `${skipLine}\ngate-verdict: {not json\n`]) {
    for (const mode of ["--reason", "--is-skip"]) {
      const r = withLog(body, (log) => spawnSync("node", [CLI, mode, log], { encoding: "utf8" }));
      assert.equal(r.status, 2, `${mode} must refuse a log carrying an unparsable verdict line, got ${r.status}: ${r.stdout}${r.stderr}`);
    }
  }
});

test("#2214: the bash consumers carry no gate-verdict literal — the cli owns the wire format", () => {
  for (const rel of ["../verify-local.sh", "../verifylocallib/steps.sh"]) {
    const src = readFileSync(resolve(import.meta.dirname, rel), "utf8");
    assert.ok(!src.includes("gate-verdict"), `${rel} still parses the wire format itself instead of calling the cli`);
  }
});
