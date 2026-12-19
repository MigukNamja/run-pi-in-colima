/**
 * Service-folder family — the rendered-copy byte-identity suite
 *.
 *
 * Every module mapped to a service folder must be tracked in that folder and
 * its rendered `.sandcastle` copy must match its source byte-for-byte, or —
 * for placeholder-carrying sources — render-equivalently against the
 * assembled-payload census, or — for a module the ship manifest renders from a
 * shared definition — forward that definition rather than carry a second copy.
 */

import { test } from "node:test";

import assert from "node:assert/strict";

import { mkdtempSync, rmSync } from "node:fs";

import { tmpdir } from "node:os";

import { join } from "node:path";

import { spawnSync } from "node:child_process";

import { readAllFiles } from "../harness/lib/readall.mjs";

import { renderPipatchAssembly } from "../harness/lib/pipatchrender.mjs";

import { ROOT, GUIDE, RENDER, modules, moduleFolders } from "./servicefolder-helpers.mjs";
import { trackedCountsUnder } from "../harness/lib/repofiles.mjs";

const TEMPLATES_FIXTURES = join(ROOT, "harness", "fixtures", "templates");

const SEAMCONTRACT = join(ROOT, "bin", "lib", "seamcontract.sh");
const SHIPMANIFEST = join(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
const PLACEHOLDER = /__[A-Z_][A-Z0-9_]*__/;

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";

function renderFolderSources(pairs, values) {
  if (pairs.length === 0) return new Map();
  const dir = mkdtempSync(join(tmpdir(), "servicefolder-render-"));
  try {
    const script = [
      `source ${JSON.stringify(RENDER)}`,
      ...pairs.map((p) => `render_template ${JSON.stringify(join(dir, p.tag))} ${JSON.stringify(p.source)} "$@" || exit 1`),
    ].join("\n");
    const r = spawnSync("bash", ["-c", script, "render_template", ...values], { encoding: "utf8" });
    assert.equal(r.status, 0, `renders of ${pairs.map((p) => p.source).join(", ")} failed: ${r.stderr}`);
    return readAllFiles(dir, pairs.map((p) => p.tag));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const seamTuiValues = () => {
  const r = spawnSync("bash", ["-c", `source ${JSON.stringify(SEAMCONTRACT)} && seam_tui_render_values`], { encoding: "utf8" });
  assert.equal(r.status, 0, `seamcontract probe failed: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
};

const sharedReexport = (module) => {
  const r = spawnSync("bash", ["-c", `source ${JSON.stringify(SHIPMANIFEST)} && shipmanifest_shared_reexport ${JSON.stringify(module)}`], { encoding: "utf8" });
  assert.equal(r.status, 0, `shipmanifest probe failed: ${r.stderr}`);
  return r.stdout.trim();
};

const ASSEMBLED_SOURCE = {
  "pipatch.mjs": "tui-run/src/pipatch-cli.mjs",
  "herdr/herdr-signalpolicy.mjs": "afk-run/src/signalpolicy.mjs",
  "proxylifecycle/proxylifecycle-signalpolicy.mjs": "afk-run/src/signalpolicy.mjs",
};

const RENDER_UNTRACKED = new Set(["tui.mts"]);

function renderedCopies(module) {
  return RENDER_UNTRACKED.has(module) ? [] : [`.sandcastle/${module}`];
}

function assertModuleCopy(module, { folderByModule, counts, buffers, renders, pipatchRender }) {
  const folder = folderByModule.get(module);
  if (folder === ".sandcastle") return;
  const plain = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
  const tplSource = `${plain}.tpl`;
  const isTpl = counts.get(tplSource) === 1;
  const source = isTpl ? tplSource : plain;
  assert.equal(
    counts.get(source), 1,
    `${plain}${isTpl ? "" : ` (or ${tplSource})`} is not tracked — the ship mapping promises this module from ${folder}, so the source lives in ${folder}/src/ and the rendered copy is what ships`,
  );
  const rendered = `.sandcastle/${module}`;
  if (RENDER_UNTRACKED.has(module)) return;
  assert.ok(
    counts.get(rendered) === 1,
    `${rendered} is not tracked — the provisioned copy stays in the tree as a rendered artifact, pinned to ${source}; removing it breaks the provisioning tree while the mapping still names the module`,
  );
  const reexport = sharedReexport(module);
  if (reexport) {
    assert.deepEqual(
      buffers.get(rendered),
      Buffer.from(`export * from "${reexport}";\n`),
      `${rendered} has drifted from the re-export of ${source} the ship manifest prescribes — it must forward ${reexport} instead of carrying a second definition, so edit ${source} and re-provision (bin/init-repo.sh), never the rendered copy. Recipe: ${GUIDE}`,
    );
    return;
  }
  if (isTpl) {
    const srcText = buffers.get(source).toString("utf8");
    assert.ok(
      PLACEHOLDER.test(srcText),
      `${source} carries the .tpl render-input marker but no __NAME__ placeholder — render-equivalence is the branch for placeholder-carrying rendered sources, and this file does not qualify`,
    );
    const goldenPath = join(TEMPLATES_FIXTURES, `${module}.golden`);
    const golden = buffers.get(`harness/fixtures/templates/${module}.golden`);
    const bytes = renders.get(module);
    assert.ok(
      bytes.equals(golden),
      `${source} rendered with the frozen value set drifted from the frozen golden ${goldenPath} — templategolden and this guard share the reference renders, never a second renderer`,
    );
    assert.ok(
      buffers.get(rendered).equals(golden),
      `${rendered} has drifted from the ${source} render — edit the folder source and re-provision (bin/init-repo.sh), never the rendered copy. Recipe: ${GUIDE}`,
    );
  } else {
    assert.deepEqual(
      buffers.get(rendered),
      module === "pipatch.mjs" ? pipatchRender : buffers.get(source),
      module === "pipatch.mjs"
        ? `${rendered} has drifted from the assembled render of tui-run/src/pipatch-cli.mjs and its split siblings (bin/lib/slice/pipatchrender.sh) — edit the folder sources and re-provision (bin/init-repo.sh), never the rendered copy (#665). Recipe: ${GUIDE}`
        : `${rendered} has drifted from ${source} — edit the service folder and re-provision (bin/init-repo.sh), never the rendered copy. Recipe: ${GUIDE}`,
    );
  }
}

test("every module mapped to a service folder is tracked there, and its rendered .sandcastle copy matches its source (byte-identity, render-equivalence for placeholder-carrying sources, or a re-export for manifest-shared sources)", () => {
  const mods = modules();
  const folderByModule = moduleFolders(mods);
  const counts = trackedCountsUnder(
    mods.flatMap((module) => {
      const folder = folderByModule.get(module);
      if (folder === ".sandcastle") return [];
      const src = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
      return [src, `${src}.tpl`, `.sandcastle/${module}`];
    }),
    ROOT,
  );
  const isTplModule = (module) => {
    const folder = folderByModule.get(module);
    if (folder === ".sandcastle") return false;
    const src = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
    return counts.get(`${src}.tpl`) === 1;
  };
  const readPaths = mods.flatMap((module) => {
    const folder = folderByModule.get(module);
    if (folder === ".sandcastle") return [];
    const src = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
    const source = counts.get(`${src}.tpl`) === 1 ? `${src}.tpl` : src;
    return isTplModule(module) ? [source, ...renderedCopies(module), `harness/fixtures/templates/${module}.golden`] : [source, ...renderedCopies(module)];
  });
  const buffers = readAllFiles(ROOT, readPaths);
  const guardDeletes = [...PROVIDER_KEY_NAMES.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]
    .map((k) => `delete process.env.${k};`)
    .join("\n");
  const renders = renderFolderSources(
    mods.filter(isTplModule).map((module) => ({ source: `${folderByModule.get(module)}/src/${module}.tpl`, tag: module })),
    [`MODEL_REF=${MODEL_REF}`, `THINKING=${THINKING}`, `IMAGE=${IMAGE}`, `GUARD_DELETES=${guardDeletes}`, ...seamTuiValues()],
  );
  const pipatchAssembly = renderPipatchAssembly();
  assert.equal(pipatchAssembly.status, 0, `render_pipatch_assembled must build the assembled payload: ${pipatchAssembly.stderr}`);
  const pipatchRender = pipatchAssembly.bytes;
  for (const module of mods) {
    assertModuleCopy(module, { folderByModule, counts, buffers, renders, pipatchRender });
  }
});
