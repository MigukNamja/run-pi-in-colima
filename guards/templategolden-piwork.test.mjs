import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES, PROVIDER_KEY_NAMES, TPL_DIR } from "./templategolden-kit.mjs";

function piWorkBodies() {
  return readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8").split("\n").filter((line) => line !== "");
}

function piWorkBlock() {
  const bodies = piWorkBodies();
  const start = bodies.findIndex((body) => body.startsWith("if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ]"));
  const end = bodies.findIndex((body) => body === "fi");
  return bodies.slice(start, end + 1).join("\n");
}

function probePiWork(block, models) {
  const dir = mkdtempSync(join(tmpdir(), "piwork-unset-"));
  try {
    const modelsPath = join(dir, "models.json");
    if (models === null) {
      rmSync(modelsPath, { force: true });
    } else {
      writeFileSync(modelsPath, models);
    }
    const script = block.replaceAll("__PROVIDER_KEY_NAMES__", PROVIDER_KEY_NAMES)
      .replaceAll("__SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__", modelsPath)
      + '\nprintf "%s=%s\\n" GREENPT_API_KEY "$GREENPT_API_KEY"\n';
    const run = spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, GREENPT_API_KEY: "AMBIENT-LEAK-VALUE" },
    });
    assert.equal(run.status, 0, `pi-work block failed to run: ${run.stderr}`);
    return {
      env: Object.fromEntries(
        run.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      ),
      stderr: run.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#334/#357: pi-work's shape-check block is extractable from the tpl and unsets the launcher's rendered provider-key names", () => {
  const bodies = piWorkBodies();
  const start = bodies.findIndex((body) => body.startsWith("if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ]"));
  const end = bodies.findIndex((body) => body === "fi");
  assert.ok(start > -1 && end > start, "could not extract the pi-work shape-check block from Dockerfile.tpl");
  const unsetLine = bodies.find((body) => body.trim().startsWith("unset "));
  assert.ok(unsetLine && unsetLine.includes("__PROVIDER_KEY_NAMES__"), "the unset list must be rendered from the launcher's provider-key names");
});

test("#334/#357: the pi-work shape check first requires a READABLE models.json, then anchors the sentinel to the exact apiKey field", () => {
  const bodies = piWorkBodies();
  const condLine = bodies.find((body) => body.includes("apiKey") && body.includes("no key required"));
  assert.ok(condLine && condLine.includes("[ -r "), "the shape check must first require a READABLE models.json — an unreadable file is an unknown state, not a legacy answer");
  assert.ok(condLine && condLine.includes('\\"apiKey\\": *\\"no key required\\"'), "the sentinel must be anchored to the exact apiKey field — a bare substring grep fires the unset on a near-miss file and silently strips keys in a legacy workspace");
});

test("#334/#357: pi-work recognizes legacy AFFIRMATIVELY by the $-led apiKey ref, and the unrecognized branch is reachable and loud on stderr", () => {
  const bodies = piWorkBodies();
  const refLine = bodies.find((body) => body.includes("elif"));
  assert.ok(refLine && refLine.includes(String.raw`\\\"apiKey\\\": *\\\"\\\$`), "legacy must be recognized AFFIRMATIVELY (a $-led apiKey ref, double-escaped so grep receives \\\$ instead of a trailing-anchor $), not as the fall-through of 'not the sentinel' — otherwise a future sentinel spelling silently lands in the don't-unset branch");
  const warnLine = bodies.find((body) => body.includes("neither proxy-shaped nor"));
  assert.ok(warnLine && warnLine.includes(">&2") && warnLine.includes("variable-ref"), "the unrecognized state must be loud on stderr — fail-open by design, never silently");
  const elseLine = bodies.find((body) => body === "else");
  assert.ok(elseLine, "the unrecognized branch must be reachable — sentinel / $-ref / else, with no silent fall-through");
});

test("#334/#357: proxy-shaped models.json unsets the ambient provider key before pi execs — and the positive shape is silent", () => {
  const sentinelModels = JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } });
  const proxied = probePiWork(piWorkBlock(), sentinelModels);
  assert.equal(proxied.env.GREENPT_API_KEY, "", "proxy-shaped models.json → the ambient key must be unset before pi execs (the last-resort net under the launcher refusal)");
  assert.equal(proxied.stderr, "", "the positive proxy shape is silent — the warning is for the unknown state only");
});

test("#334/#357: ref-shaped (${VAR}) models.json keeps the ambient key — legacy pi resolves it from its env, silently", () => {
  const legacyModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } });
  const legacy = probePiWork(piWorkBlock(), legacyModels);
  assert.equal(legacy.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "ref-shaped (${VAR}) models.json → the unset must not fire: legacy pi resolves ${GREENPT_API_KEY} from its env and would break");
  assert.equal(legacy.stderr, "", "a positively-legacy workspace is a known state — no warning (the launcher's legacy warning owns loudness there)");
});

test("#334/#357: a bare $VAR ref is also a positively-legacy ref shape — the unset must not fire, silently", () => {
  const legacyBareModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "$GREENPT_API_KEY", models: [] } } });
  const legacyBare = probePiWork(piWorkBlock(), legacyBareModels);
  assert.equal(legacyBare.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "$VAR-without-braces is also a positively-legacy ref shape → silent");
  assert.equal(legacyBare.stderr, "");
});

test("#334/#357: a near-miss file (sentinel as substring of another value or field) must not fire the unset — unrecognized is told aloud", () => {
  const nearMissModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "definitely not no key required later", models: [] } }, note: "no key required" });
  const nearMiss = probePiWork(piWorkBlock(), nearMissModels);
  assert.equal(nearMiss.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "a near-miss file (sentinel as substring of another value or field) must NOT fire the unset");
  assert.match(nearMiss.stderr, /neither proxy-shaped nor/, "an unrecognized models.json must say so — it is not silently treated as legacy");
});

test("#334/#357: a literal embedded apiKey (the pre-proxy horror shape) must not fire the unset — loud, not silent", () => {
  const embeddedModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "sk-EMBEDDED-LEAK-SHAPE", models: [] } } });
  const embedded = probePiWork(piWorkBlock(), embeddedModels);
  assert.equal(embedded.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "a literal embedded apiKey (the pre-proxy horror shape) must not fire the unset");
  assert.match(embedded.stderr, /neither proxy-shaped nor/, "an embedded-key models.json is an unrecognized state — loud, not silent");
});

test("#334/#357: unreadable models.json fails open (the unset cannot fire) and the unknown state says so on stderr", () => {
  const unknown = probePiWork(piWorkBlock(), null);
  assert.equal(unknown.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "unreadable models.json → fail-open (the unset cannot fire)");
  assert.match(unknown.stderr, /unreadable or neither proxy-shaped nor/, "the unknown state must say so on stderr instead of defaulting silently");
});

test("#334/#357: the frozen golden bakes the same conditional unset with the rendered names and the loud unrecognized-state warning", () => {
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(golden.includes("'  unset GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY'"), "the frozen golden must bake the same conditional unset with the same rendered names");
  assert.ok(golden.includes("neither proxy-shaped nor") && golden.includes("variable-ref"), "the frozen golden must bake the loud unrecognized-state warning");
});

test("#334/#357: the baked pi-work unset set equals the launcher's store-derived names (cross-pin)", () => {
  const baked = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8")
    .split("\n").filter((l) => /^ *' {2}unset [A-Z0-9_ ]+' \\$/.test(l))
    .map((l) => l.trim().replace(/^'/, "").replace(/' \\$/, "").trim().replace(/^unset /, "").trim().split(/\s+/))
    .flat().sort();
  assert.ok(baked.length > 0, "Dockerfile.golden lost the #334 conditional unset");
  assert.deepEqual(baked, [...PROVIDER_KEY_NAMES.split(" ")].sort(), "the image-baked unset names must equal the rendered provider-key names");
  const tuiGolden = readFileSync(join(FIXTURES, "tui.sh.golden"), "utf8");
  assert.match(tuiGolden, /^launcher_preflight$/m, "the golden launcher must call the no-arg shared preflight (#357: the store derives the names at launch)");
});
