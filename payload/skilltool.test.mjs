import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../harness/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();

const ROOT = resolve(import.meta.dirname, "..");
const SHIM = resolve(ROOT, ".sandcastle", ".pi", "extensions", "skill-tool.ts");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const PAYLOAD = resolve(ROOT, "bin", "lib", "initrepolib", "payload.sh");
const SLICE = resolve(ROOT, "bin", "lib", "slice", "interactiveslice.sh"), PROVISION = resolve(ROOT, "bin", "lib", "slice", "interactiveslicelib", "provision.sh");


test("the shim is never host-mirrored — absent from LOOSE_EXTENSIONS, the exclusion explained in the list", () => {
  const payload = readFileSync(PAYLOAD, "utf8");
  const start = payload.indexOf("LOOSE_EXTENSIONS=(");
  const loose = payload.slice(start, payload.indexOf("\n)", start));
  assert.match(
    payload.slice(payload.indexOf("\n)", start) + 1),
    /^\)\n/,
    "sanity: the slice ends at the array's own closing paren (the \\n) boundary), not at a paren inside the comment block",
  );
  assert.match(loose, /#184 pattern/, "sanity: the real array's pinned explainer block is inside the slice");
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

test("LOOSE_EXTENSIONS lists no git-tracked repo extension — #374: a host mirror would overwrite the stripped source on every provisioning run", () => {
  const payload = readFileSync(PAYLOAD, "utf8");
  const start = payload.indexOf("LOOSE_EXTENSIONS=(");
  const loose = payload.slice(start, payload.indexOf("\n)", start));
  const entries = [...loose.replace(/#.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const tracked = spawnSync("git", ["-C", ROOT, "ls-files", "--", ".sandcastle/.pi/extensions"], { encoding: "utf8" });
  assert.equal(tracked.status, 0, `git ls-files failed: ${tracked.stderr}`);
  const trackedPaths = new Set(tracked.stdout.trim().split("\n").filter(Boolean));
  for (const entry of entries) {
    const hit = trackedPaths.has(`.sandcastle/.pi/extensions/${entry}`)
      || [...trackedPaths].some((p) => p.startsWith(`.sandcastle/.pi/extensions/${entry}/`));
    assert.ok(
      !hit,
      `LOOSE_EXTENSIONS item '${entry}' resolves to a git-tracked repo file — the mirror loop would overwrite the repo's own stripped copy with the host's version every provisioning run, leaving the tree dirty (#374); make it repo-owned: drop it from the array and provision it from the installer checkout`,
    );
  }
});

test("provision_repo_extensions contract: absent → provisioned, never clobbered, drift warned — file and directory", () => {
  const slice = readFileSync(SLICE, "utf8");
  const prov = readFileSync(PROVISION, "utf8");
  assert.match(prov, /provision_repo_extensions\(\)/, "the pair helper exists (§2c-quater, the skill-tool shape)");
  const block = prov.slice(prov.indexOf("2c-quater)"));
  assert.ok(block.includes("prompt-history.ts") && block.includes("subagent"), "the pair helper names both extensions");
  assert.match(block, /cp -RL "\$src" "\$rel"/, "an absent item is provisioned from the installer checkout (cp -RL, symlink-dereferencing like the mirror loop)");
  assert.match(block, /cmp -s "\$src" "\$rel"/, "file drift is detected byte-wise against the installer copy");
  assert.match(block, /diff -rq "\$src" "\$rel"/, "directory drift is detected recursively — cmp on a directory is not a compare, a file-only shape would false-warn or silently pass");
  assert.match(block, /differs from the installer's/, "the drift warn names the comparison");
  assert.ok(!/\bdie\b/.test(block), "the helper never dies — losing one degrades the sandbox, it does not break provisioning (#374: warn severity)");
  const phase = slice.slice(slice.indexOf("phase_interactive_scaffold() {"));
  assert.match(phase, /provision_herdr_fork\nprovision_skill_tool\nprovision_repo_extensions/, "the pair helper is called beside the existing two");
});

test("the installer provisions the shim when absent, never clobbers, warns on drift (#185)", () => {
  const prov = readFileSync(PROVISION, "utf8");
  assert.match(prov, /cp -f "\$SKILLTOOL_SRC" "\$SKILLTOOL_REL"/, "an absent shim is provisioned from the installer checkout");
  assert.match(prov, /SKILLTOOL_SRC="\$SCRIPT_DIR\/\.\.\/\.sandcastle\/\.pi\/extensions\/skill-tool\.ts"/, "the source is the installer's own checkout, not a template");
  const guard = prov.indexOf('if [[ ! -f "$SKILLTOOL_REL" ]]; then'), copy = prov.indexOf('cp -f "$SKILLTOOL_SRC" "$SKILLTOOL_REL"');
  assert.ok(guard >= 0 && copy > guard, "the provision cp must sit inside the absence guard (an existing shim is never clobbered)");
  assert.match(prov, /cmp -s "\$SKILLTOOL_SRC" "\$SKILLTOOL_REL"/, "drift is detected byte-wise against the installer copy");
  assert.match(prov, /differs from the installer's skill-tool copy/, "the drift warn names the comparison");
});

test("severity is WARN, not the fork's die: a missing shim only degrades gracefully (#185)", () => {
  const prov = readFileSync(PROVISION, "utf8");
  const block = prov.slice(prov.indexOf("2c-ter)"));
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


function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "skilltool-"));
  const home = join(dir, "home");
  const project = join(dir, "project");
  mkdirSync(join(home, ".agents", "skills", "grilling"), { recursive: true });
  writeFileSync(join(home, ".agents", "skills", "grilling", "SKILL.md"), "# grilling\n\nGrill the caller until the requirement is sharp.\n");
  mkdirSync(join(project, ".agents", "skills", "probe-skill"), { recursive: true });
  writeFileSync(join(project, ".agents", "skills", "probe-skill", "SKILL.md"), "# probe-skill\n\nProbe the project tree and report its shape.\n");
  mkdirSync(join(dir, "outside", "evil"), { recursive: true });
  writeFileSync(join(dir, "outside", "evil", "SKILL.md"), "# escaped\n");
  symlinkSync(join(dir, "outside", "evil"), join(project, ".agents", "skills", "evil"));
  mkdirSync(join(project, ".agents", "skills-evil"), { recursive: true });
  writeFileSync(join(project, ".agents", "skills-evil", "SKILL.md"), "# sibling-prefix\n");
  symlinkSync(join(project, ".agents", "skills-evil"), join(project, ".agents", "skills", "twin"));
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
      cwd: ROOT,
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
    assert.deepEqual(
      { name: result.details.name, path: realpathSync(result.details.path) },
      { name: "grilling", path: realpathSync(userPath) },
    );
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
    assert.deepEqual(
      { name: result.details.name, path: realpathSync(result.details.path) },
      { name: "probe-skill", path: realpathSync(projectPath) },
    );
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

test("execute matrix: a symlink resolving to a sibling sharing the root prefix is refused", { skip: tsxSkip }, async () => {
  const fx = fixture();
  try {
    const result = await execute("twin", fx);
    assert.equal(result.isError, true, "the sibling-prefix escape must be an error result");
    assert.match(result.content[0].text, /Skill 'twin' resolves outside the skills root; refused/);
    assert.ok(!result.content[0].text.includes("sibling-prefix"), "the sibling's SKILL.md is never returned");
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
