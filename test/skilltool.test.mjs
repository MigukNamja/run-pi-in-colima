// Seam: the repo-owned skill-tool shim (#185, the #184 pattern). Pi has no
// "Skill" tool — skills are advertised by name and loaded with `read` — so the
// 10 ported mattpocock skills' "Call the Skill tool with `X`" phrasing
// dead-ended. The shim registers a real `skill` tool; this ticket makes the
// validated host-local shim REPO-OWNED: the committed bytes at
// .sandcastle/.pi/extensions/skill-tool.ts are the source of truth, the
// installer provisions them into fresh repos (bin/lib/interactiveslice.sh
// §2c-ter) and the file is deliberately absent from LOOSE_EXTENSIONS (a host
// mirror would silently overwrite repo edits — the herdr fork's reason class).
//
// Two layers, both offline by construction (test.yml's standing rule):
//
// 1. THE WIRING (read-the-script-text, as test/herdrbroker.test.mjs does for
//    the fork): the shim is not host-mirrored, the installer provisions when
//    absent / never clobbers / warns on drift, and the severity is WARN — a
//    missing shim only degrades gracefully (skills fall back to `read`), so
//    unlike the fork the installer must not die.
//
// 2. THE BEHAVIOR (executed, not grepped): a subprocess imports the REAL
//    committed bytes under tsx with a mock pi object and drives `execute`
//    directly — both skills roots (user + project), case-folding, the
//    not-found error with its available-skills list, traversal rejection and
//    the symlink-containment refusal. HOME and cwd are fixture directories, so
//    no host state is read and none is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "./lib/tsx-runtime.mjs";

// #191: the execute matrix runs the real shim through a tsx child — when the
// tsx/esbuild runtime can't run in this environment, those tests SKIP with a
// named reason instead of failing as assertion noise (the grep-level tests
// above run regardless). Computed once per process by the shared probe.
const tsxSkip = tsxSkipOption();

const ROOT = resolve(import.meta.dirname, "..");
const SHIM = resolve(ROOT, ".sandcastle", ".pi", "extensions", "skill-tool.ts");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const SLICE = resolve(ROOT, "bin", "lib", "interactiveslice.sh");

// ---------------------------------------------------------------------------
// 1. The wiring: repo-owned means never host-mirrored, provisioned when absent
// ---------------------------------------------------------------------------

test("the shim is never host-mirrored — absent from LOOSE_EXTENSIONS, the exclusion explained in the list", () => {
  const installer = readFileSync(INSTALLER, "utf8");
  const start = installer.indexOf("LOOSE_EXTENSIONS=(");
  // The array closes with a bare ")" line; the FIRST ")" in between sits inside
  // the herdr comment ("spec §2–§3, #65)"), so slice to the line-close instead —
  // otherwise the assert would only see the comment prefix, never the entries.
  const loose = installer.slice(start, installer.indexOf("\n)", start));
  assert.match(loose, /"prompt-history\.ts"/, "sanity: the real array entries are inside the slice");
  // Strip comments before asserting (the herdr test's discipline, tightened to
  // the whole array): the comment deliberately NAMES the file; the CODE must
  // not mention it at all — quoted or bare.
  assert.ok(
    !/skill-tool\.ts/.test(loose.replace(/#.*$/gm, "")),
    "skill-tool.ts must not be listed in LOOSE_EXTENSIONS — once repo-owned, a host mirror would silently overwrite repo edits",
  );
  assert.match(
    loose,
    /skill-tool\.ts/,
    "the exclusion must be explained in the list itself (the herdr comment block is the model)",
  );
  assert.match(loose, /#184 pattern/, "the comment ties the exclusion to the established repo-owned pattern");
});

test("the installer provisions the shim when absent, never clobbers, warns on drift (#185)", () => {
  const slice = readFileSync(SLICE, "utf8");
  // provision-when-absent, from the installer's own checkout (the #184 shape)
  assert.match(slice, /cp -f "\$SKILLTOOL_SRC" "\$SKILLTOOL_REL"/, "an absent shim is provisioned from the installer checkout");
  assert.match(slice, /SKILLTOOL_SRC="\$SCRIPT_DIR\/\.\.\/\.sandcastle\/\.pi\/extensions\/skill-tool\.ts"/, "the source is the installer's own checkout, not a template");
  // never-clobber: the copy is guarded on absence (repo-owned edits stay)
  const guard = slice.indexOf('if [[ ! -f "$SKILLTOOL_REL" ]]; then');
  const copy = slice.indexOf('cp -f "$SKILLTOOL_SRC" "$SKILLTOOL_REL"');
  assert.ok(guard >= 0 && copy > guard, "the provision cp must sit inside the absence guard (an existing shim is never clobbered)");
  // drift warns without dying (repo-owned by design)
  assert.match(slice, /cmp -s "\$SKILLTOOL_SRC" "\$SKILLTOOL_REL"/, "drift is detected byte-wise against the installer copy");
  assert.match(slice, /differs from the installer's skill-tool copy/, "the drift warn names the comparison");
});

test("severity is WARN, not the fork's die: a missing shim only degrades gracefully (#185)", () => {
  const slice = readFileSync(SLICE, "utf8");
  // Only the helper's own text (comment + function): the slice must NOT run on
  // into the phase body, where the loose-extensions dangling-symlink die lives.
  const block = slice.slice(slice.indexOf("2c-ter)"), slice.indexOf("phase_interactive_scaffold() {", slice.indexOf("2c-ter)")));
  assert.ok(block.includes("provision_skill_tool()"), "the skill-tool helper was found (marker → phase entry)");
  assert.ok(
    !/\bdie\b/.test(block),
    "the installer must not die on a missing shim — skills fall back to `read`, so refusal is not required (unlike the unconditional herdr bridge)",
  );
  assert.match(block, /no skill-tool shim to provision/, "a fork-less installer checkout warns with the remedy instead of dying");
  assert.match(block, /REPO-OWNED SKILL-TOOL SHIM/, "the remedy names the header the provisioned file must carry");
});

test("the committed shim carries the repo-owned header and the registration surface", () => {
  const shim = readFileSync(SHIM, "utf8");
  assert.match(shim, /^\/\/ REPO-OWNED SKILL-TOOL SHIM — source of truth is this repo; host copies are provisioned, never mirrored\.$/m, "the repo-owned header line");
  assert.match(shim, /name: "skill"/, "the tool registers under the name the ported skills call");
});

// ---------------------------------------------------------------------------
// 2. The behavior: direct-execute matrix against the real committed bytes
// ---------------------------------------------------------------------------
//
// Each case spawns a fresh subprocess (cwd = the repo, so tsx and typebox
// resolve; the script then chdirs into the fixture project BEFORE importing
// the shim, because roots() reads process.cwd() at execute time) with HOME
// pointed at the fixture user root.

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "skilltool-"));
  const home = join(dir, "home");
  const project = join(dir, "project");
  // user root: grilling (the skill the issue's e2e evidence used)
  mkdirSync(join(home, ".agents", "skills", "grilling"), { recursive: true });
  writeFileSync(join(home, ".agents", "skills", "grilling", "SKILL.md"), "# grilling\n\nGrill the caller until the requirement is sharp.\n");
  // project root: probe-skill — a HYPHENATED name, project overrides global
  mkdirSync(join(project, ".agents", "skills", "probe-skill"), { recursive: true });
  writeFileSync(join(project, ".agents", "skills", "probe-skill", "SKILL.md"), "# probe-skill\n\nProbe the project tree and report its shape.\n");
  // a symlink escaping the skills root: project/.agents/skills/evil → outside
  mkdirSync(join(dir, "outside", "evil"), { recursive: true });
  writeFileSync(join(dir, "outside", "evil", "SKILL.md"), "# escaped\n");
  symlinkSync(join(dir, "outside", "evil"), join(project, ".agents", "skills", "evil"));
  return { dir, home, project };
}

function runShim({ name, home, project }) {
  const script = [
    `process.chdir(${JSON.stringify(project)});`,
    `const m = await import(${JSON.stringify(pathToFileURL(SHIM).href)});`,
    `const ext = m.default?.default ?? m.default; // tsx's ESM-TS interop may wrap the factory`,
    `if (typeof ext !== "function") throw new Error("export shape: " + JSON.stringify(Object.keys(m.default ?? {})));`,
    `let tool;`,
    `ext({ registerTool: (t) => { tool = t; } });`,
    `const result = await tool.execute("test-call-id", { name: ${JSON.stringify(name)} });`,
    `console.log(JSON.stringify(result));`,
  ].join("\n");
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT, // tsx + typebox resolve from the repo; the script chdirs itself
      env: { ...process.env, HOME: home },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => res({ code, out, err }));
  });
}

async function execute(name, fx) {
  const r = await runShim({ name, home: fx.home, project: fx.project });
  assert.equal(r.code, 0, `shim harness failed: ${r.err}`);
  return JSON.parse(r.out.trim().split("\n").pop());
}

test("execute matrix: grilling loads from the user root, naming the file so relative refs stay resolvable", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("grilling", fx);
    assert.ok(!result.isError, `not an error: ${JSON.stringify(result)}`);
    const userPath = join(fx.home, ".agents", "skills", "grilling", "SKILL.md");
    assert.match(result.content[0].text, new RegExp(`Loaded skill 'grilling' from .*/\\.agents/skills/grilling/SKILL\\.md`));
    assert.ok(result.content[0].text.includes(userPath), "the result names the exact file it loaded");
    assert.ok(result.content[0].text.includes("Grill the caller until the requirement is sharp."), "the SKILL.md contents are returned");
    assert.deepEqual(result.details, { name: "grilling", path: userPath });
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("execute matrix: a hyphenated skill resolves from the PROJECT root (project overrides global)", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("probe-skill", fx);
    assert.ok(!result.isError, `not an error: ${JSON.stringify(result)}`);
    const projectPath = join(fx.project, ".agents", "skills", "probe-skill", "SKILL.md");
    assert.ok(result.content[0].text.includes(projectPath), `must load the project-root copy: ${result.content[0].text}`);
    assert.ok(result.content[0].text.includes("Probe the project tree"), "the project SKILL.md contents are returned");
    assert.deepEqual(result.details, { name: "probe-skill", path: projectPath });
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("execute matrix: 'Grilling' case-folds onto the same skill", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("Grilling", fx);
    assert.ok(!result.isError, `not an error: ${JSON.stringify(result)}`);
    assert.match(result.content[0].text, /Loaded skill 'grilling' from /, "the folded name is what loads");
    assert.ok(result.content[0].text.includes("Grill the caller"), "same content as the lowercase call");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("execute matrix: an unknown skill is an error listing what IS available", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("no-such-skill-xyz", fx);
    assert.equal(result.isError, true, "the not-found path must be an error result");
    assert.match(result.content[0].text, /Skill 'no-such-skill-xyz' not found in:/);
    assert.match(result.content[0].text, /Available skills: probe-skill, grilling/, "both roots' skills are listed, project root first");
    assert.ok(!("details" in result), "no details on the not-found path");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("execute matrix: traversal shapes are rejected by the name allowlist, never resolved", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("../../etc/passwd", fx);
    assert.equal(result.isError, true, "the traversal name must be an error result");
    assert.match(result.content[0].text, /Invalid skill name '\.\.\/\.\.\/etc\/passwd'/);
    assert.match(result.content[0].text, /Use lowercase letters, numbers, dots or hyphens/, "the rejection names the allowlist");
    assert.ok(!result.content[0].text.includes("root:"), "no file contents leaked");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("execute matrix: a symlink escaping the skills root is refused by the containment check", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("evil", fx);
    assert.equal(result.isError, true, "the escape must be an error result");
    assert.match(result.content[0].text, /Skill 'evil' resolves outside the skills root; refused/);
    assert.ok(!result.content[0].text.includes("escaped"), "the outside SKILL.md is never returned");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
