import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPMANIFEST = join(ROOT, "bin", "lib", "shipmanifest.sh");
const GUIDE = "docs/specs/service-relocation.md";
const CONTRACT_SECTIONS = ["## What crosses the seam", "## Invariants", "## Error modes", "## Index"];
const TEMPLATES_FIXTURES = join(ROOT, "test", "fixtures", "templates");
const RENDER = join(ROOT, "bin", "lib", "render.sh");
const SENTENCES = join(ROOT, "bin", "lib", "sentences.sh");
const SEAMCONTRACT = join(ROOT, "bin", "lib", "seamcontract.sh");
const PLACEHOLDER = /__[A-Z_][A-Z0-9_]*__/;

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";

function ship(expression) {
  const r = spawnSync("bash", ["-c", `source "${SHIPMANIFEST}"; ${expression}`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `shipmanifest.sh must source and answer (${expression}): ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

function tracked(pattern) {
  const r = spawnSync("git", ["ls-files", "--", pattern], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files ${pattern}: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

const modules = () => ship("shipmanifest_service_entries");
const folderOf = (module) => ship(`shipmanifest_service_source ${module}`)[0];
const serviceFolders = () => [...new Set(modules().map(folderOf).filter((f) => f !== ".sandcastle"))].sort();

function renderFolderSource(source, values) {
  const dir = mkdtempSync(join(tmpdir(), "servicefolder-render-"));
  const dst = join(dir, "rendered");
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(SENTENCES)} && render_template ${JSON.stringify(dst)} ${JSON.stringify(source)} "$@" \"\${SENTENCE_ARGS[@]}\"`,
        "render_template",
        ...values,
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, `render of ${source} failed: ${r.stderr}`);
    return readFileSync(dst);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const seamTuiValues = () => {
  const r = spawnSync("bash", ["-c", `source ${JSON.stringify(SEAMCONTRACT)} && seam_tui_render_values`], { encoding: "utf8" });
  assert.equal(r.status, 0, `seamcontract probe failed: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
};

test("every service folder named by the ship manifest exists, owns its sources and suites, and carries the README contract", () => {
  const folders = serviceFolders();
  assert.ok(
    folders.length >= 1,
    `a service folder exists only once shipmanifest_service_source names it (ADR-0024). Mapping read: ${modules().map((m) => `${m} -> ${folderOf(m)}`).join(", ")}. Recipe: ${GUIDE}`,
  );
  for (const folder of folders) {
    assert.ok(existsSync(join(ROOT, folder)), `${folder} is named by shipmanifest_service_source but does not exist — the mapping and the tree disagree`);
    const readme = join(folder, "README.md");
    assert.ok(
      existsSync(join(ROOT, readme)),
      `${readme} is the service contract (#361's format) — a folder of sources without one is a directory, not a domain. Recipe: ${GUIDE}`,
    );
    const text = readFileSync(join(ROOT, readme), "utf8");
    for (const section of CONTRACT_SECTIONS) {
      assert.ok(
        text.includes(section),
        `${readme} is missing the "${section}" section — the contract shape credential-proxy/README.md established (what crosses the seam, the invariants, the error modes, the index). Recipe: ${GUIDE}`,
      );
    }
    for (const sub of ["src", "test"]) {
      assert.ok(
        existsSync(join(ROOT, folder, sub)),
        `${folder}/${sub}/ is missing — every service folder separates its sources (src/) from its suites (test/) (ADR-0028). Recipe: ${GUIDE}`,
      );
    }
    const suites = tracked(`${folder}/test/*.test.mjs`);
    assert.ok(
      suites.length >= 1,
      `${folder}/test/ holds no tracked *.test.mjs — a service's suites move with its sources into test/ (ADR-0028); a suite that stays elsewhere is the navigation this whole pattern exists to remove`,
    );
  }
});

test("every module mapped to a service folder is tracked there, and its rendered .sandcastle copy matches its source (byte-identity, or render-equivalence for placeholder-carrying sources)", () => {
  for (const module of modules()) {
    const folder = folderOf(module);
    if (folder === ".sandcastle") continue;
    const plain = `${folder}/src/${module}`;
    const tplSource = `${plain}.tpl`;
    const isTpl = tracked(tplSource).length === 1;
    const source = isTpl ? tplSource : plain;
    assert.equal(
      tracked(source).length, 1,
      `${plain}${isTpl ? "" : ` (or ${tplSource})`} is not tracked — the ship mapping promises this module from ${folder}, so the source lives in ${folder}/src/ and the rendered copy is what ships (ADR-0028/0030)`,
    );
    const rendered = `.sandcastle/${module}`;
    assert.ok(
      tracked(rendered).length === 1,
      `${rendered} is not tracked — the provisioned copy stays in the tree as a rendered artifact, pinned to ${source}; removing it breaks the provisioning tree while the mapping still names the module`,
    );
    if (isTpl) {
      const srcText = readFileSync(join(ROOT, source), "utf8");
      assert.ok(
        PLACEHOLDER.test(srcText),
        `${source} carries the .tpl render-input marker but no __NAME__ placeholder — render-equivalence is the ADR-0030 branch for placeholder-carrying rendered sources, and this file does not qualify`,
      );
      const goldenPath = join(TEMPLATES_FIXTURES, `${module}.golden`);
      const golden = readFileSync(goldenPath);
      const guardDeletes = [...PROVIDER_KEY_NAMES.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]
        .map((k) => `delete process.env.${k};`)
        .join("\n");
      const bytes = renderFolderSource(source, [
        `MODEL_REF=${MODEL_REF}`,
        `THINKING=${THINKING}`,
        `IMAGE=${IMAGE}`,
        `GUARD_DELETES=${guardDeletes}`,
        ...seamTuiValues(),
      ]);
      assert.ok(
        bytes.equals(golden),
        `${source} rendered with the frozen value set drifted from the frozen golden ${goldenPath} — templategolden and this guard share the reference renders, never a second renderer (ADR-0030)`,
      );
      assert.ok(
        readFileSync(join(ROOT, rendered)).equals(golden),
        `${rendered} has drifted from the ${source} render — edit the folder source and re-provision (bin/init-repo.sh), never the rendered copy (ADR-0030). Recipe: ${GUIDE}`,
      );
    } else {
      assert.deepEqual(
        readFileSync(join(ROOT, rendered)),
        readFileSync(join(ROOT, source)),
        `${rendered} has drifted from ${source} — edit the service folder and re-provision (bin/init-repo.sh), never the rendered copy. Recipe: ${GUIDE}`,
      );
    }
  }
});

test("the relocation recipe is reachable from the guard that enforces it", () => {
  const guide = readFileSync(join(ROOT, GUIDE), "utf8");
  assert.match(guide, /ADR-0024/, "the guide names the decision it mechanizes");
  for (const step of ["shipmanifest_afk_source", "package.json", ".sandcastle", "README", "src/", "test/"]) {
    assert.ok(guide.includes(step), `${GUIDE} must mention ${step} — a guide that omits a step sends the next move back to re-deriving it from a closed ticket`);
  }
});
