// #169 — the installer's done summary must render, not execute.
//
// Found in triage: the banner heredoc is unquoted (`cat <<NEXT_EOF`,
// bin/init-repo.sh) and two lines carried unescaped backticks, so
// `pi update --extensions` and `pi update` EXECUTED on the host during every
// provisioning run (#153 introduced it) — their stdout spliced into the
// banner where the backticked phrases should render. The fix escapes the two
// pairs; the delimiter STAYS unquoted ($REPO, ${#NPM_EXTENSIONS[@]},
// $MODEL_REF, $THINKING, $IMAGE_AFK must keep expanding).
//
// Contract (decision record, contract 4 — three targeted assertions, no
// golden; the banner's full bytes stay free-form):
//   1. the verdict line;
//   2. the launcher block renders with the repo path (cd <fixture-repo> and
//      both launcher commands present);
//   3. the bind-mount sentence, whitespace-normalized (re-wrapping passes,
//      rewording fails).
// Plus one deliberate extension (flagged in the work order): RENDER PURITY —
// the banner render must execute nothing, proven with a stubbed `pi` first on
// PATH that records every invocation into a canary file. Never the real pi.
//
// Extraction is delimiter-based, not line-number-based: the body between the
// line `cat <<NEXT_EOF` and the next line that is exactly `NEXT_EOF`. The
// exactly-one-heredoc guard runs first so a second heredoc or a drifted
// delimiter fails loudly instead of rendering the wrong block.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);

const INSTALLER = readFileSync(R("bin/init-repo.sh"), "utf8");
const LINES = INSTALLER.split("\n");
const startIdx = LINES.findIndex((l) => l.trimEnd() === "cat <<NEXT_EOF");
const endIdx = startIdx >= 0 ? LINES.findIndex((l, i) => i > startIdx && l === "NEXT_EOF") : -1;
const BANNER_BODY = startIdx >= 0 && endIdx > startIdx ? LINES.slice(startIdx + 1, endIdx).join("\n") : "";

// Fixture values: never the real environment; the rendered banner must show
// THESE strings so $REPO expansion is provably exercised.
const FIXTURE = {
  REPO: "/tmp/donesummary-fixture-repo",
  MODEL_REF: "fixture-model-ref",
  THINKING: "fixture-thinking",
  IMAGE_AFK: "fixture-image-afk:latest",
  NPM_EXTENSIONS: ["fixture-ext-one", "fixture-ext-two"],
};

function renderBanner() {
  if (!BANNER_BODY) {
    throw new Error("donesummary: extracted banner body is empty — extraction assumes `cat <<NEXT_EOF` … NEXT_EOF delimiters in bin/init-repo.sh");
  }
  const dir = mkdtempSync(join(tmpdir(), "donesummary-"));
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const canary = join(dir, "canary.txt");
  // Stubbed pi: every invocation appends to the canary AND echoes to stdout —
  // the echo is what splices into the banner pre-fix, corrupting the phrase.
  writeFileSync(
    join(binDir, "pi"),
    '#!/bin/sh\nprintf \'pi %s\\n\' "$*" >> "$CANARY"\necho "[canary] pi $*"\n',
    { mode: 0o755 },
  );
  const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const script = [
    `export CANARY=${shq(canary)}`, // exported: the stub runs as a child process
    `PATH=${shq(binDir)}:"$PATH"`,
    `REPO=${shq(FIXTURE.REPO)}`,
    `MODEL_REF=${shq(FIXTURE.MODEL_REF)}`,
    `THINKING=${shq(FIXTURE.THINKING)}`,
    `IMAGE_AFK=${shq(FIXTURE.IMAGE_AFK)}`,
    `NPM_EXTENSIONS=(${FIXTURE.NPM_EXTENSIONS.map(shq).join(" ")})`,
    "cat <<NEXT_EOF",
    BANNER_BODY,
    "NEXT_EOF",
    "",
  ].join("\n");
  const scriptPath = join(dir, "render.sh");
  writeFileSync(scriptPath, script);
  const r = spawnSync("bash", [scriptPath], { encoding: "utf8" });
  const canaryLines = existsSync(canary)
    ? readFileSync(canary, "utf8").split("\n").filter(Boolean)
    : [];
  rmSync(dir, { recursive: true, force: true });
  if (r.status !== 0) {
    throw new Error(`donesummary: banner render exited ${r.status}:\n${r.stderr}`);
  }
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", canaryLines };
}

test("#169 extraction guard: exactly one NEXT_EOF heredoc in the installer, body non-empty", () => {
  assert.equal((INSTALLER.match(/<<NEXT_EOF/g) ?? []).length, 1, "exactly one NEXT_EOF heredoc expected — extraction is delimiter-based and assumes it");
  assert.ok(startIdx >= 0, "opening `cat <<NEXT_EOF` delimiter line not found");
  assert.ok(endIdx > startIdx, "closing NEXT_EOF delimiter line not found");
  assert.ok(BANNER_BODY.length > 0, "extracted banner body is empty — extraction grabbed the wrong block");
});

test("#169 render purity: the banner render executes nothing (stubbed-pi canary stays absent)", () => {
  const { canaryLines } = renderBanner();
  assert.deepEqual(
    canaryLines,
    [],
    `the done summary must only DESCRIBE commands, never run them — a stubbed pi (first on PATH) was invoked during render:\n  ${canaryLines.join("\n  ")}`,
  );
});

test("#169 display intent survives: the backticked `pi update --extensions` phrase renders literally", () => {
  const { stdout } = renderBanner();
  assert.ok(
    stdout.includes("`pi update --extensions`"),
    `the literal backticked phrase is missing from the rendered banner — unescaped backticks let command substitution eat it. The extensions bullet rendered as:\n${stdout.split("\n").filter((l) => /update|extensions/.test(l)).join("\n")}`,
  );
});

test("#169 contract 1: the verdict line", () => {
  const { stdout } = renderBanner();
  assert.ok(
    stdout.includes("Sandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only)."),
    `verdict line missing from the rendered banner:\n${stdout.slice(0, 400)}`,
  );
});

test("#169 contract 2: the launcher block renders with the fixture repo path and both launcher commands", () => {
  const { stdout } = renderBanner();
  assert.ok(stdout.includes(`cd ${FIXTURE.REPO}`), `rendered banner must cd into $REPO — expected '${FIXTURE.REPO}' (proves the fixture's $REPO expansion is exercised, not skipped)`);
  assert.ok(stdout.includes("bin/tui.sh"), "launcher command bin/tui.sh missing from the rendered banner");
  assert.ok(stdout.includes("bin/afk.sh"), "launcher command bin/afk.sh missing from the rendered banner");
});

test("#169 contract 3: the bind-mount sentence survives re-wrapping (whitespace-normalized)", () => {
  const { stdout } = renderBanner();
  const norm = stdout.replace(/\s+/g, " ");
  assert.ok(
    norm.includes(
      "The container bind-mounts THIS working tree (head strategy): edits and commits you make in the TUI land on your current branch directly.",
    ),
    "bind-mount sentence (whitespace-normalized) missing from the rendered banner — reworded? re-wrapping passes, rewording fails",
  );
});
