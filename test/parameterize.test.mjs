// Seam: the installer's AFK parameterization pass over main.mts — spec §4
// items 1–6, extracted to bin/lib/parameterize.awk (issue #34). Item 7 (the
// #18 errored-turn exit guard) is appended by bin/lib/afkslice.sh separately
// and is outside this program's scope. Item 6 is the ADR-0007 config staging
// (fs import, presence guard, configMounts). The awk program is a pure
// text→text transform (variables bound via -v, no shell interpolation), so
// it is exercisable offline: feed a minimal stock-shaped main.mts, assert
// the full parameterized output. The expected text below is hand-derived
// from the documented pass (docs/specs/install-refactor.md §4, ADR-0003) —
// an independent spec, not a copy of the awk logic.
//
// Catches: stock-template shape drift (anchors moved/renamed upstream) and
// pass regressions (items dropped, values mis-emitted — e.g. a bad lockstep
// edit to maxIterations). Misses: the install-time verification grep PAT
// list in bin/lib/afkslice.sh, which stays install-time (documented gap).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const AWK = resolve(import.meta.dirname, "..", "bin", "lib", "parameterize.awk");
const MODEL = "glm-5.3-flash";
// #92: the pass emits the QUALIFIED reference — resolved and validated at
// install time against the copied provider set — never the bare id.
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture-afk";
const ARGS = ["-v", `model=${MODEL}`, "-v", `model_ref=${MODEL_REF}`, "-v", `thinking=${THINKING}`, "-v", `image=${IMAGE}`, "-v", "keys=GREENPT_API_KEY TENSORX_API_KEY", "-f", AWK];

function runPass(body) {
  const dir = mkdtempSync(join(tmpdir(), "parameterize-"));
  try {
    const fixture = join(dir, "main.mts");
    writeFileSync(fixture, body);
    return spawnSync("awk", [...ARGS, fixture], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Minimal stock-shaped main.mts: the four anchors the pass keys on
// (import line, `await run({`, the agent line, `sandbox: docker(),`).
const STOCK = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

export const template = true;

await run({
  agent: pi("${MODEL}"),
  sandbox: docker(),
});
`;

// Hand-derived expected output, straight from spec §4's own enumeration of
// the pass (items 1–6; item 7 is the separately-appended #18 guard):
// item 1 thinking-as-model-suffix (AFK_AGENT line; qualified ref, #92),
// item 2 maxIterations,
// item 3 branchStrategy, item 4 sandbox imageName (+ config mounts),
// item 5 security guard, item 6 config staging (ADR-0007).
const EXPECTED = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync } from "node:fs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — keys come only from
// .sandcastle/.env (resolveEnv reads the file first). Deleting these
// kills the only leak path: an empty .env value falling through to an
// inherited host variable. One delete per copied provider's key (#91),
// derived from the same parse the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
delete process.env.GH_TOKEN;

// Config staging (ADR-0007): the provisioned config is mounted read-only
// at /home/agent/.sandcastle-config/ and the image's ENTRYPOINT wrapper
// copies it into /home/agent/.pi/agent/ at container start — nothing
// config-ish is baked, so provider/advisor edits take effect on the next
// launch without a rebuild. models.json is required (fail fast with the
// remedy); advisor.json is optional (pi-advisor-flow defaults without it).
if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
  // Git credential (ADR-0008): this repo's read-write deploy key + the
  // generated ssh_config/known_hosts, mounted read-only at /home/agent/.ssh.
  { hostPath: ".sandcastle/ssh", sandboxPath: "/home/agent/.ssh", readonly: true },
];

export const template = true;

const AFK_AGENT = pi("${MODEL_REF}:${THINKING}");

const runResult = await run({
  agent: AFK_AGENT,
  maxIterations: 20,
  branchStrategy: { type: "merge-to-head" },
  sandbox: docker({ imageName: "${IMAGE}", mounts: configMounts }),
});
`;

test("parameterization pass emits spec §4 items 1–6 over a stock-shaped main.mts", () => {
  const r = runPass(STOCK);
  assert.equal(r.status, 0, `pass failed (rc=${r.status}): ${r.stderr}`);
  assert.equal(r.stdout, EXPECTED);
});

test("shape drift fails loudly: exit 3, stderr names the missing anchor", () => {
  // Stock template drift: the agent anchor no longer matches (different
  // constructor shape) — the pass must refuse, not silently emit a partial.
  const drifted = STOCK.replace(`  agent: pi("${MODEL}"),\n`, "");
  const r = runPass(drifted);
  assert.equal(r.status, 3, `expected exit 3 on drift, got rc=${r.status}`);
  assert.match(r.stderr, /agent-line\/maxIterations\/branchStrategy/);
});
