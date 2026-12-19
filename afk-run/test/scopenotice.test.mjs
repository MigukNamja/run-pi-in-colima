import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  NOTICE_PREFIX,
  scopeBlockFromBody,
  classifyDeclared,
  landingsLines,
  listQueueIssues,
  main,
} from "../src/scopenotice.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = resolve(import.meta.dirname, "..", "src", "scopenotice.mjs");

const bodyWith = (paths) => `#676 the ticket\n\nSome prose.\n\n## Scope\n\n\`\`\`paths\n${paths.join("\n")}\n\`\`\`\n\ntrailing prose\n`;

function capture() {
  const out = { text: "" };
  return { out, stream: { write: (s) => void (out.text += s) } };
}

test("#676 the declared scope block is parsed: comments and blanks skipped, absent block is null", () => {
  assert.deepEqual(scopeBlockFromBody(bodyWith([".github/scripts/verify-local.sh", "", "# a comment", "afk-run/src/diffcov.mjs"])), [
    ".github/scripts/verify-local.sh",
    "afk-run/src/diffcov.mjs",
  ]);
  assert.equal(scopeBlockFromBody("#676 no scope declared here"), null);
  assert.equal(scopeBlockFromBody(""), null);
  assert.equal(scopeBlockFromBody(undefined), null);
  assert.deepEqual(scopeBlockFromBody("~~~\nnot a block\n~~~"), null);
});

test("#676 an unterminated block runs to the end of the body — the paths still count", () => {
  assert.deepEqual(scopeBlockFromBody("```paths\ntools/hook.sh\nsecond.sh"), ["tools/hook.sh", "second.sh"]);
});

test("#676 classification reuses diffcov's pure path function: an unlisted .sh outside bin/ needs a human, an exempt one does not, a glob is unclassifiable", () => {
  const c = classifyDeclared([
    "tools/hook.sh",
    ".github/scripts/verify-local.sh",
    "bin/lib/afksync.sh",
    "afk-run/src/diffcov.mjs",
    "test/thing.sh",
    "tools/*.sh",
  ]);
  assert.deepEqual(c.untraceable, ["tools/hook.sh"]);
  assert.deepEqual(c.exempt, [".github/scripts/verify-local.sh"]);
  assert.deepEqual(c.globs, ["tools/*.sh"]);
});

test("#676 the notice names the tickets and states the morning, prefixed for the console filter", () => {
  const issues = [
    { number: 101, body: bodyWith(["tools/hook.sh"]) },
    { number: 102, body: bodyWith([".github/scripts/verify-local.sh", "afk-run/src/diffcov.mjs"]) },
    { number: 103, body: "no scope block at all" },
  ];
  const lines = landingsLines(issues);
  assert.deepEqual(lines, [
    `${NOTICE_PREFIX}1 of 3 queued tickets need a human to land them`,
    `${NOTICE_PREFIX}#101 tools/hook.sh`,
    `${NOTICE_PREFIX}the night works them; the exit files a ready-for-human bug`,
  ]);
});

test("#676 nothing declared, or an exempt-only queue, prints nothing — a silent launch is the common case", () => {
  assert.deepEqual(landingsLines([]), []);
  assert.deepEqual(landingsLines(null), []);
  assert.deepEqual(landingsLines([{ number: 1, body: "prose" }]), []);
  assert.deepEqual(landingsLines([{ number: 2, body: bodyWith(["bin/lib/afksync.sh", ".github/scripts/suite-log-verdict.sh"]) }]), []);
});

test("#676 a glob is reported as unclassifiable rather than guessed at, and never as needing a human", () => {
  const lines = landingsLines([{ number: 7, body: bodyWith(["tools/*.sh"]) }]);
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0],
    `${NOTICE_PREFIX}#7 tools/*.sh is a glob; declare literal paths`,
  );
});

test("#676 the gh listing is fail-soft: a non-zero status, a non-array payload or a throw all read as no queue", () => {
  const ok = { status: 0, stdout: JSON.stringify([{ number: 1, body: "" }]) };
  assert.deepEqual(listQueueIssues({ spawn: () => ok }), [{ number: 1, body: "" }]);
  assert.equal(listQueueIssues({ spawn: () => ({ status: 1, stdout: "" }) }), null);
  assert.equal(listQueueIssues({ spawn: () => ({ status: 0, stdout: "{}" }) }), null);
  assert.equal(listQueueIssues({ spawn: () => ({ status: 0, stdout: "not json" }) }), null);
  assert.equal(
    listQueueIssues({
      spawn: () => {
        throw new Error("gh missing");
      },
    }),
    null,
  );
});

test("#676 the listing asks for the pick filter's own label, so the notice can never name a ticket the night will not pick", () => {
  let seen = null;
  listQueueIssues({ spawn: (bin, args) => ((seen = { bin, args }), { status: 0, stdout: "[]" }) });
  assert.equal(seen.bin, "gh");
  assert.deepEqual(seen.args.slice(0, 6), ["issue", "list", "--state", "open", "--label", "ready-for-agent"]);
  assert.match(seen.args[seen.args.length - 1], /number,title,body/);
});

test("#676 main: an unusable flag is exit 2 with usage; a gh failure is exit 0 and silence (advisory never refuses)", () => {
  const bad = capture();
  assert.equal(main(["--nope"], bad.stream, bad.stream), 2);
  assert.match(bad.out.text, /usage: node scopenotice\.mjs/);

  const bare = capture();
  assert.equal(main(["--root", "/nonexistent-root-for-the-test"], bare.stream, bare.stream), 0);
  assert.equal(bare.out.text, "");

  const help = capture();
  assert.equal(main(["--help"], help.stream, help.stream), 0);
  assert.match(help.out.text, /^usage: node scopenotice\.mjs/);
});

test("#676 the shipped CLI runs: --help is 0, a bad flag is 2", () => {
  const help = spawnSync(process.execPath, [CLI, "--help"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^usage: node scopenotice\.mjs/);
  const bad = spawnSync(process.execPath, [CLI, "--nope"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(bad.status, 2);
});

test("#865: the landing notice reports a locked-scope overlap only when the lock is ON", () => {
  const dir = mkdtempSync(join(tmpdir(), "scopenotice-"));
  try {
    const issues = [{ number: 5, body: "```paths\ntest/\n```" }];
    assert.deepEqual(landingsLines(issues, true, dir), []);
    mkdirSync(join(dir, ".github/scripts"), { recursive: true });
    writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), JSON.stringify({ paths: [{ path: "test/a.sh" }] }));
    assert.deepEqual(landingsLines(issues, false, dir), []);
    assert.match(landingsLines(issues, true, dir).join("\n"), /#5 the night will refuse it: test\/a\.sh/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2211: a malformed lock entry is a named skip line, never a crash — the notice keeps its advisory contract", () => {
  const dir = mkdtempSync(join(tmpdir(), "scopenotice-"));
  try {
    mkdirSync(join(dir, ".github/scripts"), { recursive: true });
    writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), JSON.stringify({ paths: [{ path: "./" }] }));
    const lines = landingsLines([{ number: 9, body: "```paths\ntest/a.sh\n```" }], true, dir);
    assert.match(lines.join("\n"), /#9 the night will skip it: its scope judgment failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
