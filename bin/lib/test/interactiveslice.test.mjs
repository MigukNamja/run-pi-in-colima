import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { readAllFiles } from "../../../harness/lib/readall.mjs";
import { ROOT, MODULE, ISL_LIB, MODEL_REF, THINKING, IMAGE, KEYS, makeInteractivesliceRepo, HERDR_SRC_NAMES, runInteractiveslicePhase, readBucket } from "../../../harness/lib/interactiveslicekit.mjs";

test("#128: the render modules drive the render through the tracked sources, not through a stale template path", () => {
  const renderherdr = readFileSync(resolve(ISL_LIB, "renderherdr.sh"), "utf8"), renderdocker = readFileSync(resolve(ISL_LIB, "renderdocker.sh"), "utf8");
  const tuirender = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tuirender.sh"), "utf8"), pipatchrender = readFileSync(resolve(ROOT, "bin", "lib", "slice", "pipatchrender.sh"), "utf8");
  assert.ok(tuirender.includes('render_template .sandcastle/tui.mts "$SCRIPT_DIR/../tui-run/src/tui.mts.tpl"'), "the interactive render must read the runner's folder source — tui-run/src/tui.mts.tpl is the tracked production source");
  assert.ok(renderherdr.includes("render_tui_entry"), "the herdr render module drives the render through bin/lib/slice/tuirender.sh");
  assert.ok(!renderherdr.includes("lib/slice/tpl/tui.mts.tpl"), "the stale template path bin/lib/slice/tpl/tui.mts.tpl must be gone from the render step");
  assert.ok(pipatchrender.includes(".sandcastle/pipatch.mjs"), "pipatchrender.sh assembles .sandcastle/pipatch.mjs from the split sources");
  assert.ok(renderdocker.includes("render_pipatch_assembled"), "the dockerfile render module drives the payload assembly through bin/lib/slice/pipatchrender.sh");
  assert.ok(!renderdocker.includes("tui-run/src/pipatch.mjs"), "the slice step must not render the tui-run/src/pipatch sources directly — the assembly lives in pipatchrender.sh (#665, the entry is pipatch-cli.mjs)");
});

test("#128: tui.mts renders with the derived model/thinking/image and the no-inheritance guards", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".sandcastle", "pipatch.mjs"), "utf8"), readFileSync(resolve(ROOT, ".sandcastle", "pipatch.mjs"), "utf8"), "the scaffold's pipatch payload is byte-identical to the tracked twin");
    const tui = readFileSync(join(dir, ".sandcastle", "tui.mts"), "utf8"), launch = readFileSync(join(dir, ".sandcastle", "tui-launch.mts"), "utf8");
    assert.ok(tui.includes(`const MODEL_REF = "${MODEL_REF}";`) && tui.includes(`const THINKING = "${THINKING}";`), "tui.mts must bake the qualified model ref + thinking");
    assert.ok(tui.includes(`imageName: "${IMAGE}"`) && launch.includes("imageName,") && !launch.includes(`imageName: "${IMAGE}"`), "tui.mts bakes the interactive image tag (bin/tui.sh parses it there); tui-launch.mts consumes it and must never re-pin");
    for (const k of [...KEYS.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]) {
      assert.ok(tui.includes(`delete process.env.${k}`), `tui.mts must carry the ${k} no-inheritance guard (#91/#219; with #337 the forwards map supplies the container copy and the delete keeps the dist fallback from re-importing the ambient value)`);
    }
    assert.ok(launch.includes("env: { ...passthroughEnv, ...forwarded, ...(githubRw?.env ?? {}) },") && launch.includes("proxyPlan.forwarded"), "the planEnv forwards map merges over the passthrough env (#337, #327)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: every herdr source is staged as the byte-exact copy of herdr/src", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const staged = readAllFiles(dir, HERDR_SRC_NAMES.map((n) => join(".sandcastle", n))), sources = readAllFiles(ROOT, HERDR_SRC_NAMES.map((n) => join("herdr", "src", n)));
    for (const name of HERDR_SRC_NAMES) {
      assert.ok(
        staged.get(join(".sandcastle", name)).equals(sources.get(join("herdr", "src", name))),
        `${name} must be the byte-exact copy of herdr/src/${name}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: Dockerfile renders with the npm list and NO baked advisor block", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const df = readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8"), adv = readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8");
    assert.ok(df.includes('"pi-advisor-flow"'), "the Dockerfile must bake the npm extension list");
    assert.ok(!/^COPY[^\n]*advisor\.json/m.test(df), "no advisor COPY block may remain (config is mounted, not baked)");
    assert.ok(!/^COPY[^\n]*models\.json/m.test(df), "no models.json COPY block may remain (config is mounted, not baked)");
    assert.ok(df.includes("COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh"), "the entrypoint wrapper must be baked");
    assert.ok(adv.includes(MODEL_REF.split("/").pop()), "the host advisor.json must be staged at .sandcastle/ for the mount");
    assert.ok(existsSync(join(dir, ".sandcastle", "entrypoint.sh")), "the phase must render .sandcastle/entrypoint.sh (a build hash input)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: extensions and pi context copy from the host config; absent items warn-skip", () => {
  const { dir, home } = makeInteractivesliceRepo();
  try {
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "extensions", "loose-one", "ext.ts")), "the loose extension must be copied into .sandcastle/.pi/extensions/");
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "agent", "APPEND_SYSTEM.md")), "APPEND_SYSTEM.md must be copied into .sandcastle/.pi/agent/");
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "agent", "AGENTS.md")), "AGENTS.md must be copied into .sandcastle/.pi/agent/");
    rmSync(join(home, ".pi", "agent", "AGENTS.md"));
    rmSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true, force: true });
    const { r: r2, buckets: b2 } = runInteractiveslicePhase(dir, home);
    assert.equal(r2.status, 0, `absent items must warn-skip, not die: ${r2.stderr}`);
    const warns = readBucket(readFileSync(b2, "utf8"), "warnings");
    assert.match(warns, /AGENTS\.md/, "the missing context file must be warned about");
    assert.match(warns, /loose-one/, "the missing extension must be warned about");
    void buckets;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: the advisor gate refuses a literal-key advisor.json — NOT baked, run survives", () => {
  const { dir, home } = makeInteractivesliceRepo({ advisor: "dirty" });
  try {
    const { r, buckets } = runInteractiveslicePhase(dir, home);
    assert.equal(r.status, 0, "a refused advisor.json must not kill the provisioning run");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.json")), "the dirty advisor.json must NOT be baked");
    const df = readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8");
    assert.ok(!df.includes("advisor.json /home/agent"), "the advisor COPY block must be absent");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /advisor\.json/, "the refusal must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#666 the entry interactiveslice.sh sources the topic modules from its own dir; every interactiveslice-set function is defined exactly once across the set", () => {
  const entry = readFileSync(MODULE, "utf8");
  const files = ["interactiveslicelib/stage.sh", "interactiveslicelib/provision.sh", "interactiveslicelib/renderdocker.sh", "interactiveslicelib/renderherdr.sh"], defs = new Map();
  for (const f of files) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "slice", f), "utf8");
    assert.equal([...entry.matchAll(new RegExp(`^source "\\$INTERACTIVESLICE_DIR/${f}" \\|\\| return 1$`, "gm"))].length, 1, `${f} sourced exactly once from its own dir`);
    for (const m of src.matchAll(/^(\w+)\(\) \{/gm)) defs.set(m[1], [...(defs.get(m[1]) ?? []), f]);
  }
  assert.deepEqual([...defs.entries()].filter(([, s]) => s.length > 1), [], "one definition site per function in the interactiveslice set");
  assert.match(entry, /^phase_interactive_scaffold\(\) \{/m, "the orchestrator stays in the entry with the ladder");
});
