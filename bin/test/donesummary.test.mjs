import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", "..", p);
const BIN_DIR = R("bin");

const MODULE = readFileSync(R("bin/lib/initrepolib/donesummary.sh"), "utf8");
const TPL = readFileSync(R("bin/lib/tpl/done-summary.tpl"), "utf8");

const FIXTURE = {
  REPO: "/tmp/donesummary-fixture-repo",
  MODEL_REF: "fixture-model-ref",
  THINKING: "fixture-thinking",
  IMAGE_AFK: "fixture-image-afk:latest",
  NPM_EXTENSIONS: ["fixture-ext-one", "fixture-ext-two"],
};

function renderBanner(scriptDir) {
  const dir = mkdtempSync(join(tmpdir(), "donesummary-"));
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  const canary = join(dir, "canary.txt");
  writeFileSync(
    join(binDir, "pi"),
    '#!/bin/sh\nprintf \'pi %s\\n\' "$*" >> "$CANARY"\necho "[canary] pi $*"\n',
    { mode: 0o755 },
  );
  const shq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const script = [
    `export CANARY=${shq(canary)}`,
    `PATH=${shq(binDir)}:"$PATH"`,
    `SCRIPT_DIR=${shq(scriptDir)}`,
    `REPO=${shq(FIXTURE.REPO)}`,
    `MODEL_REF=${shq(FIXTURE.MODEL_REF)}`,
    `THINKING=${shq(FIXTURE.THINKING)}`,
    `IMAGE_AFK=${shq(FIXTURE.IMAGE_AFK)}`,
    `NPM_EXTENSIONS=(${FIXTURE.NPM_EXTENSIONS.map(shq).join(" ")})`,
    `die() { printf '%s\\n' "ERROR: $*" >&2; exit 1; }`,
    `source ${shq(R("bin/lib/render.sh"))}`,
    `source ${shq(R("bin/lib/initrepolib/donesummary.sh"))}`,
    "print_done_banner",
    "",
  ].join("\n");
  const scriptPath = join(dir, "render.sh");
  writeFileSync(scriptPath, script);
  const r = spawnSync("bash", [scriptPath], { encoding: "utf8" });
  const canaryLines = existsSync(canary)
    ? readFileSync(canary, "utf8").split("\n").filter(Boolean)
    : [];
  rmSync(dir, { recursive: true, force: true });
  if (scriptDir === BIN_DIR && r.status !== 0) {
    throw new Error(`donesummary: banner render exited ${r.status}:\n${r.stderr}`);
  }
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", canaryLines };
}

test("#169/#666: the module renders bin/lib/tpl/done-summary.tpl through render_template with the five placeholders", () => {
  assert.match(MODULE, /render_template "\$banner" "\$SCRIPT_DIR\/lib\/tpl\/done-summary\.tpl"/,
    "the banner must render through the repo renderer (bin/lib/render.sh), not a second heredoc");
  assert.match(MODULE, /mktemp "\$\{TMPDIR:-\/tmp\}\/done-summary\.XXXXXX"/,
    "the render target must be a mktemp file (the #150 convention: TMPDIR fallback, no PID-guessable path)");
  assert.match(MODULE, /cat "\$banner"/, "the rendered summary must reach stdout");
  assert.equal((MODULE.match(/render_template/g) ?? []).length, 1, "exactly one render call expected");
  for (const p of ["REPO", "MODEL_REF", "THINKING", "IMAGE_AFK", "NPM_COUNT"]) {
    assert.ok(MODULE.includes(`"${p}=`), `render pair "${p}" missing from the module`);
  }
  const names = [...TPL.matchAll(/__([A-Z_][A-Z0-9_]*)__/g)].map((m) => m[1]);
  assert.ok(names.length > 0, "template carries no placeholders — the render would emit raw text");
  assert.deepEqual([...new Set(names)].sort(), ["IMAGE_AFK", "MODEL_REF", "NPM_COUNT", "REPO", "THINKING"],
    "template placeholder set diverged from the module's render pairs");
});

test("#169 render purity: the banner render executes nothing (stubbed-pi canary stays absent)", () => {
  const { canaryLines } = renderBanner(BIN_DIR);
  assert.deepEqual(
    canaryLines,
    [],
    `the done summary must only DESCRIBE commands, never run them — a stubbed pi (first on PATH) was invoked during render:\n  ${canaryLines.join("\n  ")}`,
  );
});

test("#169 failure shape: a missing template dies with the re-pull remedy naming the tpl", () => {
  const dir = mkdtempSync(join(tmpdir(), "donesummary-missing-"));
  const { stderr, stdout } = renderBanner(dir);
  assert.match(stderr, /done-summary render failed/, "the render-failure refusal must name itself");
  assert.match(stderr, /bin\/lib\/tpl\/done-summary\.tpl/, "the refusal must point at the missing tpl");
  assert.match(stderr, /re-pull \(git pull\) and re-run bin\/init-repo\.sh/, "the refusal must carry the remedy");
  assert.equal(stdout, "", "a failed render must print no partial banner");
});

test("#169 display intent survives: the backticked `pi update --extensions` phrase renders literally", () => {
  const { stdout } = renderBanner(BIN_DIR);
  assert.ok(
    stdout.includes("`pi update --extensions`"),
    `the literal backticked phrase is missing from the rendered banner — the template lost the backticks. The extensions bullet rendered as:\n${stdout.split("\n").filter((l) => /update|extensions/.test(l)).join("\n")}`,
  );
});

test("#169 contract 1: the verdict line", () => {
  const { stdout } = renderBanner(BIN_DIR);
  assert.ok(
    stdout.includes("Sandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only)."),
    `verdict line missing from the rendered banner:\n${stdout.slice(0, 400)}`,
  );
});

test("#169 contract 2: the launcher block renders with the fixture repo path and both launcher commands", () => {
  const { stdout } = renderBanner(BIN_DIR);
  assert.ok(stdout.includes(`cd ${FIXTURE.REPO}`), `rendered banner must cd into $REPO — expected '${FIXTURE.REPO}' (proves the fixture's $REPO expansion is exercised, not skipped)`);
  assert.ok(stdout.includes("bin/tui.sh"), "launcher command bin/tui.sh missing from the rendered banner");
  assert.ok(stdout.includes("bin/afk.sh"), "launcher command bin/afk.sh missing from the rendered banner");
});

test("#169 contract 3: the bind-mount sentence survives re-wrapping (whitespace-normalized)", () => {
  const { stdout } = renderBanner(BIN_DIR);
  const norm = stdout.replace(/\s+/g, " ");
  assert.ok(
    norm.includes(
      "The container bind-mounts THIS working tree (head strategy): edits and commits you make in the TUI land on your current branch directly.",
    ),
    "bind-mount sentence (whitespace-normalized) missing from the rendered banner — reworded? re-wrapping passes, rewording fails",
  );
});
