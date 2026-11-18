import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const AWK = resolve(import.meta.dirname, "..", "bin", "lib", "parameterize.awk");
const MODEL = "glm-5.3-flash";
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture-afk";
const ARGS = ["-v", `model=${MODEL}`, "-v", `model_ref=${MODEL_REF}`, "-v", `thinking=${THINKING}`, "-v", `image=${IMAGE}`, "-v", "keys=GREENPT_API_KEY TENSORX_API_KEY", "-v", "models_rel=.sandcastle/models.json", "-v", "advisor_rel=.sandcastle/advisor.json", "-v", "stage_dir=/home/agent/.sandcastle-config", "-f", AWK];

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

const STOCK = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

export const template = true;

await run({
  agent: pi("${MODEL}"),
  sandbox: docker(),
});
`;

const EXPECTED = `import { run, pi } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { existsSync } from "node:fs";

// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env
// values must NEVER reach the container — key values come only from the
// credential-proxy store (ADR-0020). Deleting these kills the only leak
// path: an inherited host variable falling through to the container.
// One delete per copied provider's key (#91), derived from the same parse
// the installer gates with — plus GH_TOKEN.
delete process.env.GREENPT_API_KEY;
delete process.env.TENSORX_API_KEY;
delete process.env.GH_TOKEN;

// Config staging (ADR-0007): the provisioned config is mounted read-only
// at /home/agent/.sandcastle-config/ and the image's ENTRYPOINT wrapper
// copies it into /home/agent/.pi/agent/ at container start — nothing
// config-ish is baked, so provider/advisor edits take effect on the next
// launch without a rebuild. models.json is required (fail fast with the
// remedy); advisor.json is optional (the advisor extension defaults without it).
if (!existsSync(".sandcastle/models.json")) {
  console.error("ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).");
  process.exit(1);
}
const configMounts = [
  { hostPath: ".sandcastle/models.json", sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ...(existsSync(".sandcastle/advisor.json")
    ? [{ hostPath: ".sandcastle/advisor.json", sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true }]
    : []),
  // Git credential (ADR-0012): none — the fine-grained PAT (GH_TOKEN, via the
  // runner env) rides the helper baked into the image at build time.
];

export const template = true;

const AFK_AGENT = pi(process.env.AFK_MODEL || "${MODEL_REF}:${THINKING}");

const runResult = await run({
  agent: AFK_AGENT,
  maxIterations: 10,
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
  const drifted = STOCK.replace(`  agent: pi("${MODEL}"),\n`, "");
  const r = runPass(drifted);
  assert.equal(r.status, 3, `expected exit 3 on drift, got rc=${r.status}`);
  assert.match(r.stderr, /agent-line\/maxIterations\/branchStrategy/);
});
