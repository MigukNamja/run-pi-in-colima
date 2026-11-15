import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readAllFiles } from "./lib/readall.mjs";
import { repoFiles } from "./lib/repofiles.mjs";
import { renderPipatchAssembly } from "./lib/pipatchrender.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHIPMANIFEST = join(ROOT, "bin", "lib", "shipmanifest.sh");
const GUIDE = "docs/specs/service-relocation.md";
const INTERFACE_SECTION = "## Interface";
const CONTRACT_SECTIONS = ["## What crosses the seam", INTERFACE_SECTION, "## Invariants", "## Error modes", "## Index"];
const TEMPLATES_FIXTURES = join(ROOT, "test", "fixtures", "templates");
const RENDER = join(ROOT, "bin", "lib", "render.sh");
const SENTENCES = join(ROOT, "bin", "lib", "sentences.sh");
const SEAMCONTRACT = join(ROOT, "bin", "lib", "seamcontract.sh");
const PLACEHOLDER = /__[A-Z_][A-Z0-9_]*__/;

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";

const shipMemo = new Map();
function ship(expression) {
  if (shipMemo.has(expression)) return shipMemo.get(expression);
  const r = spawnSync("bash", ["-c", `source "${SHIPMANIFEST}"; ${expression}`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `shipmanifest.sh must source and answer (${expression}): ${r.stderr}`);
  const rows = r.stdout.split("\n").filter(Boolean);
  shipMemo.set(expression, rows);
  return rows;
}

const modules = () => ship("shipmanifest_service_entries");
const hostOnlyFolders = () => ship("shipmanifest_host_only_folders");

function moduleFolders(names) {
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(SHIPMANIFEST)}; for m in "$@"; do printf '%s\\0' "$m=$(shipmanifest_service_source "$m")"; done`, "module-folders", ...names],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `shipmanifest_service_source over ${names.length} modules: ${r.stderr}`);
  const map = new Map();
  for (const seg of r.stdout.split("\0").filter(Boolean)) {
    const eq = seg.indexOf("=");
    map.set(seg.slice(0, eq), seg.slice(eq + 1));
  }
  return map;
}

const serviceFolders = () => [...new Set(moduleFolders(modules()).values())].filter((f) => f !== ".sandcastle").sort();

function trackedCounts(paths) {
  const uniq = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${uniq.length} paths: ${r.stderr}`);
  const counts = new Map(uniq.map((p) => [p, 0]));
  for (const p of r.stdout.split("\n").filter(Boolean)) counts.set(p, (counts.get(p) ?? 0) + 1);
  return counts;
}

function trackedSuites(folders) {
  const r = spawnSync("git", ["ls-files", "--", ...folders.map((f) => `${f}/test/*.test.mjs`)], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${folders.length} suite globs: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\n").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/test/`));
    if (f) byFolder.get(f).push(p);
  }
  return byFolder;
}

function existAll(relPaths) {
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

function srcEntries(folders) {
  const r = spawnSync(
    "bash",
    ["-c", 'for d in "$@"; do for e in "$d"/src/* "$d"/src/.[!.]*; do [ -e "$e" ] && printf \'%s\\0\' "$e"; done; done\nexit 0', "src-entries", ...folders],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `src listings over ${folders.length} folders failed: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\0").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/src/`));
    if (f) byFolder.get(f).push(p.slice(f.length + 5));
  }
  return byFolder;
}

function renderFolderSources(pairs, values) {
  if (pairs.length === 0) return new Map();
  const dir = mkdtempSync(join(tmpdir(), "servicefolder-render-"));
  try {
    const script = [
      `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(SENTENCES)}`,
      ...pairs.map((p) => `render_template ${JSON.stringify(join(dir, p.tag))} ${JSON.stringify(p.source)} "$@" "\${SENTENCE_ARGS[@]}" || exit 1`),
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

test("every service folder named by the ship manifest exists, owns its sources and suites, and carries the README contract", () => {
  const folders = serviceFolders();
  const byModule = moduleFolders(modules());
  assert.ok(
    folders.length >= 1,
    `a service folder exists only once shipmanifest_service_source names it (ADR-0024). Mapping read: ${[...byModule].map(([m, f]) => `${m} -> ${f}`).join(", ")}. Recipe: ${GUIDE}`,
  );
  const existing = existAll(folders.flatMap((f) => [f, `${f}/README.md`, `${f}/src`, `${f}/test`]));
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  const suitesByFolder = trackedSuites(folders);
  for (const folder of folders) {
    assert.ok(existing.has(folder), `${folder} is named by shipmanifest_service_source but does not exist — the mapping and the tree disagree`);
    const readme = `${folder}/README.md`;
    assert.ok(
      existing.has(readme),
      `${readme} is the service contract (#361's format) — a folder of sources without one is a directory, not a domain. Recipe: ${GUIDE}`,
    );
    const text = readmes.get(readme).toString("utf8");
    for (const section of CONTRACT_SECTIONS) {
      assert.ok(
        text.includes(section),
        `${readme} is missing the "${section}" section — the contract shape is five sections (what crosses the seam, the interface, the invariants, the error modes, the index; ADR-0031 added Interface between the seam and the invariants). Recipe: ${GUIDE}`,
      );
    }
    const positions = CONTRACT_SECTIONS.map((section) => text.indexOf(section));
    assert.ok(
      positions[0] < positions[1] && positions[1] < positions[2],
      `${readme} carries ${INTERFACE_SECTION} outside its ruled place between "## What crosses the seam" and "## Invariants" (ADR-0031: what the seam carries, then what the folder's code offers, then the invariants)`,
    );
    for (const sub of ["src", "test"]) {
      assert.ok(
        existing.has(`${folder}/${sub}`),
        `${folder}/${sub}/ is missing — every service folder separates its sources (src/) from its suites (test/) (ADR-0028). Recipe: ${GUIDE}`,
      );
    }
    const suites = suitesByFolder.get(folder);
    assert.ok(
      suites.length >= 1,
      `${folder}/test/ holds no tracked *.test.mjs — a service's suites move with its sources into test/ (ADR-0028); a suite that stays elsewhere is the navigation this whole pattern exists to remove`,
    );
  }
});

test("every host-only folder named by the ship manifest exists with the folder shape, and is never also a shipped service folder — present in the tree, one kind only (ADR-0034: a directory-scale gate relocates to its own folder once the category exists)", () => {
  const folders = hostOnlyFolders();
  assert.ok(
    folders.length >= 1,
    "the host-only declaration is exercised — comment-gate/ is the folder the category exists for (#422)",
  );
  const svcFolders = serviceFolders();
  const existing = existAll(folders.flatMap((f) => [f, `${f}/README.md`, `${f}/src`, `${f}/test`]));
  for (const folder of folders) {
    assert.ok(existing.has(folder), `${folder} is declared host-only but does not exist — the manifest and the tree disagree`);
    assert.ok(
      !svcFolders.includes(folder),
      `${folder} is declared host-only yet shipmanifest_service_source also maps shipped modules to it — a folder is one kind, never both`,
    );
    const readme = `${folder}/README.md`;
    assert.ok(
      existing.has(readme),
      `${readme} is the folder contract (ADR-0031) — a host-only folder is census-pinned to the same five-section shape. Recipe: ${GUIDE}`,
    );
    for (const sub of ["src", "test"]) {
      assert.ok(
        existing.has(`${folder}/${sub}`),
        `${folder}/${sub}/ is missing — the folder shape is src/ + test/ + README.md (ADR-0028). Recipe: ${GUIDE}`,
      );
    }
  }
});

test("every host-only README carries the five ruled contract sections, in their ruled order (ADR-0031)", () => {
  const folders = hostOnlyFolders();
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  for (const folder of folders) {
    const readme = `${folder}/README.md`;
    const text = readmes.get(readme).toString("utf8");
    for (const section of CONTRACT_SECTIONS) {
      assert.ok(
        text.includes(section),
        `${readme} is missing the "${section}" section — the contract shape is five sections (ADR-0031). Recipe: ${GUIDE}`,
      );
    }
    const positions = CONTRACT_SECTIONS.map((section) => text.indexOf(section));
    assert.ok(
      positions[0] < positions[1] && positions[1] < positions[2],
      `${readme} carries ${INTERFACE_SECTION} outside its ruled place between "## What crosses the seam" and "## Invariants" (ADR-0031)`,
    );
  }
});

test("every host-only Interface section names the gate's modes, flags and exit codes — the interface is the contract (ADR-0031)", () => {
  const folders = hostOnlyFolders();
  const readmes = readAllFiles(ROOT, folders.map((f) => `${f}/README.md`));
  for (const folder of folders) {
    const readme = `${folder}/README.md`;
    const text = readmes.get(readme).toString("utf8");
    const iface = text.slice(text.indexOf(INTERFACE_SECTION), text.indexOf("\n## ", text.indexOf(INTERFACE_SECTION) + 1));
    for (const demand of ["check", "fix", "scope", "--staged", "--base", "--json", "--dry-run", "--all", "0", "1", "2"]) {
      assert.ok(
        iface.includes(demand),
        `${readme}'s ${INTERFACE_SECTION} section does not name "${demand}" — the gate's modes, flags and exit codes are the contract's interface (ADR-0031)`,
      );
    }
  }
});

test("every host-only folder holds tracked suites — the folder's suites move with its sources (ADR-0028)", () => {
  const folders = hostOnlyFolders();
  const suitesByFolder = trackedSuites(folders);
  for (const folder of folders) {
    const suites = suitesByFolder.get(folder);
    assert.ok(
      suites.length >= 1,
      `${folder}/test/ holds no tracked *.test.mjs — the folder's suites move with its sources (ADR-0028); a suite that stays elsewhere is the navigation this whole pattern exists to remove`,
    );
  }
});

test("a host-only folder is installer-private and ships nowhere: the payload mapping never maps a module to it, and the ship list never names it", () => {
  const folders = hostOnlyFolders();
  const allEntries = ship("shipmanifest_entries");
  const mods = modules();
  const folderByModule = moduleFolders(mods);
  for (const folder of folders) {
    for (const module of mods) {
      assert.notEqual(
        folderByModule.get(module),
        folder,
        `${module} maps to ${folder} through shipmanifest_service_source, but the folder is declared host-only — ships-nowhere means the payload mapping never names it`,
      );
    }
    for (const entry of allEntries) {
      assert.ok(
        !entry.startsWith(`${folder}/`),
        `SHIPMANIFEST_ENTRIES names ${entry} inside host-only folder ${folder} — installer-private means the ship list never touches it`,
      );
    }
  }
});

test("host-only src modules share no module name with a shipped module, and the payload census carries no rendered twin of them", () => {
  const folders = hostOnlyFolders();
  const shippedNames = new Set(modules().map(stripTpl));
  const mods = modules();
  const srcByFolder = srcEntries(folders);
  const twinCounts = trackedCounts(
    folders.flatMap((f) => srcByFolder.get(f).map((name) => `.sandcastle/${stripTpl(name)}`)),
  );
  for (const folder of folders) {
    for (const f of srcByFolder.get(folder)) {
      const name = stripTpl(f);
      assert.ok(
        !shippedNames.has(name),
        `${folder}/src/${f} shares its module name with a shipped module (${name}) — the payload census would read it as a rendered twin`,
      );
      assert.equal(
        twinCounts.get(`.sandcastle/${name}`),
        0,
        `${folder}/src/${name} must have no .sandcastle/ rendered twin — host-only means the payload tree never carries it`,
      );
    }
  }
});

const ASSEMBLED_SOURCE = { "pipatch.mjs": "tui-run/src/pipatch-cli.mjs" };

function assertModuleCopy(module, { folderByModule, counts, buffers, renders, pipatchRender }) {
  const folder = folderByModule.get(module);
  if (folder === ".sandcastle") return;
  const plain = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
  const tplSource = `${plain}.tpl`;
  const isTpl = counts.get(tplSource) === 1;
  const source = isTpl ? tplSource : plain;
  assert.equal(
    counts.get(source), 1,
    `${plain}${isTpl ? "" : ` (or ${tplSource})`} is not tracked — the ship mapping promises this module from ${folder}, so the source lives in ${folder}/src/ and the rendered copy is what ships (ADR-0028/0030)`,
  );
  const rendered = `.sandcastle/${module}`;
  assert.ok(
    counts.get(rendered) === 1,
    `${rendered} is not tracked — the provisioned copy stays in the tree as a rendered artifact, pinned to ${source}; removing it breaks the provisioning tree while the mapping still names the module`,
  );
  if (isTpl) {
    const srcText = buffers.get(source).toString("utf8");
    assert.ok(
      PLACEHOLDER.test(srcText),
      `${source} carries the .tpl render-input marker but no __NAME__ placeholder — render-equivalence is the ADR-0030 branch for placeholder-carrying rendered sources, and this file does not qualify`,
    );
    const goldenPath = join(TEMPLATES_FIXTURES, `${module}.golden`);
    const golden = buffers.get(`test/fixtures/templates/${module}.golden`);
    const bytes = renders.get(module);
    assert.ok(
      bytes.equals(golden),
      `${source} rendered with the frozen value set drifted from the frozen golden ${goldenPath} — templategolden and this guard share the reference renders, never a second renderer (ADR-0030)`,
    );
    assert.ok(
      buffers.get(rendered).equals(golden),
      `${rendered} has drifted from the ${source} render — edit the folder source and re-provision (bin/init-repo.sh), never the rendered copy (ADR-0030). Recipe: ${GUIDE}`,
    );
  } else {
    assert.deepEqual(
      buffers.get(rendered),
      module === "pipatch.mjs" ? pipatchRender : buffers.get(source),
      module === "pipatch.mjs"
        ? `${rendered} has drifted from the assembled render of tui-run/src/pipatch-cli.mjs and its split siblings (bin/lib/pipatchrender.sh) — edit the folder sources and re-provision (bin/init-repo.sh), never the rendered copy (#665, ADR-0030). Recipe: ${GUIDE}`
        : `${rendered} has drifted from ${source} — edit the service folder and re-provision (bin/init-repo.sh), never the rendered copy. Recipe: ${GUIDE}`,
    );
  }
}

test("every module mapped to a service folder is tracked there, and its rendered .sandcastle copy matches its source (byte-identity, or render-equivalence for placeholder-carrying sources)", () => {
  const mods = modules();
  const folderByModule = moduleFolders(mods);
  const counts = trackedCounts(
    mods.flatMap((module) => {
      const folder = folderByModule.get(module);
      if (folder === ".sandcastle") return [];
      const src = ASSEMBLED_SOURCE[module] ?? `${folder}/src/${module}`;
      return [src, `${src}.tpl`, `.sandcastle/${module}`];
    }),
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
    return isTplModule(module) ? [source, `.sandcastle/${module}`, `test/fixtures/templates/${module}.golden`] : [source, `.sandcastle/${module}`];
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

test("the relocation recipe is reachable from the guard that enforces it", () => {
  const guide = readFileSync(join(ROOT, GUIDE), "utf8");
  assert.match(guide, /ADR-0024/, "the guide names the decision it mechanizes");
  for (const step of ["shipmanifest_afk_source", "package.json", ".sandcastle", "README", "src/", "test/"]) {
    assert.ok(guide.includes(step), `${GUIDE} must mention ${step} — a guide that omits a step sends the next move back to re-deriving it from a closed ticket`);
  }
});

function stripTpl(name) {
  return name.endsWith(".tpl") ? name.slice(0, -4) : name;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DERIVED_DOC_EXTENSIONS = new Set(["md", "mdx", "golden", "json", "yml", "yaml", "toml", "txt", "png", "jpg", "jpeg", "svg", "ico", "gif", "lock", "html", "css", "gitignore", "dockerignore"]);

function moduleReferenceRe(module) {
  return new RegExp("(?<![A-Za-z0-9_$-])" + escapeRegExp(module) + "(?![A-Za-z0-9_$-])");
}

function strictImportRe(module) {
  return new RegExp("\\bimport\\s+([^;(`]{0,300}?)\\s*from\\s*\\\\?[\"']([^\"'\\\\]*\\/)?" + escapeRegExp(module) + "\\\\?[\"']", "g");
}

function looseImportRe(module) {
  return new RegExp("\\bimport\\b[^;\\n]{0,300}?\\bfrom\\b\\s*\\\\?[\"'][^\"'\\\\]*\\/?" + escapeRegExp(module) + "\\\\?[\"']");
}

function importClauseSymbols(clause) {
  const symbols = [];
  let rest = clause.trim();
  const named = rest.match(/\{([\s\S]*?)\}/);
  if (named) {
    const before = rest.slice(0, named.index).replace(/,/g, "").trim();
    if (before) symbols.push(before);
    for (const part of named[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const binding = piece.match(/^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      assert.ok(binding, `unparseable named-import member "${piece}" in "${clause.trim()}"`);
      symbols.push(binding[1]);
    }
    rest = "";
  }
  if (rest) {
    const namespace = rest.match(/\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (namespace) {
      symbols.push(namespace[1]);
    } else {
      const def = rest.replace(/,/g, "").trim();
      if (def) {
        assert.match(def, /^[A-Za-z_$][\w$]*$/, `unparseable import clause "${clause.trim()}"`);
        symbols.push(def);
      }
    }
  }
  return symbols;
}

function classifyConsumer(path, text, module, referencedModules) {
  const symbols = [];
  for (const m of text.matchAll(strictImportRe(module))) symbols.push(...importClauseSymbols(m[1]));
  if (symbols.length) return { form: "import", symbols: [...new Set(symbols)] };
  const dynamicReads = /\bimport\s*\(/.test(text) && referencedModules.size === 1 && referencedModules.has(module)
    ? [...new Set([...text.matchAll(/\bmod\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))]
    : [];
  if (dynamicReads.length) return { form: "dynamic", symbols: dynamicReads };
  assert.ok(
    !looseImportRe(module).test(text),
    `cannot classify a consumer form: ${path} references ${module} inside an import statement the derivation cannot read — extend the derivation, because ADR-0031 rules loud failure over silent skipping`,
  );
  return { form: "artifact", symbols: [] };
}

function locallyDeclared(text, symbol) {
  if (new RegExp("\\bexport\\s+(?:async\\s+)?(?:function|class|const|let|var)\\s+" + escapeRegExp(symbol) + "\\b").test(text)) return true;
  for (const m of text.matchAll(/export\s*\{([^}]*)\}(\s*from\s*["'][^"']+["'])?/g)) {
    if (!m[2] && new RegExp("\\b" + escapeRegExp(symbol) + "\\b").test(m[1])) return true;
  }
  return false;
}

function reExportedFrom(text, symbol) {
  for (const m of text.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    for (const part of m[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const exported = piece.split(/\s+as\s+/)[0].replace(/^type\s+/, "").trim();
      if (exported === symbol) return m[2];
    }
  }
  const star = text.match(/export\s*\*\s*from\s*["']([^"']+)["']/);
  return star ? star[1] : null;
}

function resolveSpecifier(fromDir, specifier) {
  const parts = (specifier.startsWith("./") || specifier.startsWith("../") ? fromDir : "").split("/").filter(Boolean);
  for (const segment of specifier.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function newSurface(folderDef) {
  const srcFiles = [...folderDef.srcFiles].sort();
  return { name: folderDef.name, srcFiles, moduleNames: srcFiles.map(stripTpl), consumedModules: new Set(), symbolDemands: new Map(), cliDemands: [] };
}

function isCandidatePath(path, folder, renderedNames) {
  if (path.startsWith(`${folder}/`)) return false;
  if (path.startsWith(".sandcastle/") && (renderedNames.has(path.slice(".sandcastle/".length)) || path.startsWith(".sandcastle/.pi/"))) return false;
  if (path.startsWith("test/fixtures/")) return false;
  const base = path.split("/").pop();
  const stem = base.endsWith(".tpl") ? base.slice(0, -4) : base;
  const ext = stem.includes(".") ? stem.split(".").pop() : "";
  return ext !== "" && !DERIVED_DOC_EXTENSIONS.has(ext);
}

function referenceReMap(surfaces) {
  const reByModule = new Map();
  for (const surface of surfaces.values()) {
    for (const module of surface.moduleNames) {
      if (!reByModule.has(module)) reByModule.set(module, moduleReferenceRe(module));
    }
  }
  return reByModule;
}

function referencedModulesOf(text, module, reByModule) {
  const referenced = new Set([module]);
  for (const [otherModule, otherRe] of reByModule) {
    if (otherModule !== module && otherRe.test(text)) referenced.add(otherModule);
  }
  return referenced;
}

function consumersOf(tree, surface, module, reByModule, renderedNames) {
  const consumers = [];
  for (const path of tree.paths) {
    if (!isCandidatePath(path, surface.name, renderedNames)) continue;
    const text = tree.read(path);
    if (!reByModule.get(module).test(text)) continue;
    const referencedModules = referencedModulesOf(text, module, reByModule);
    consumers.push({ path, ...classifyConsumer(path, text, module, referencedModules) });
  }
  return consumers;
}

function ownerFolderLookup(surfaces) {
  const prefixes = [...surfaces.values()].map((surface) => [`${surface.name}/src/`, surface]);
  return (sourcePath) => {
    const hit = prefixes.find(([prefix]) => sourcePath.startsWith(prefix));
    return hit ? hit[1] : null;
  };
}

function declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) {
  if (locallyDeclared(moduleText, symbol)) return null;
  const from = reExportedFrom(moduleText, symbol);
  if (!from) return null;
  const declarer = resolveSpecifier(dirname(modulePath), from);
  const owner = ownerOf(declarer);
  return owner ? { surface: owner, module: declarer.split("/").pop() } : null;
}

function attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath, ownerOf }) {
  const declared = declaringSurfaceOf(moduleText, modulePath, symbol, ownerOf) ?? { surface, module };
  if (!declared.surface.symbolDemands.has(symbol)) declared.surface.symbolDemands.set(symbol, { module: declared.module, via: new Set() });
  declared.surface.symbolDemands.get(symbol).via.add(consumerPath);
}

function cliDemandsOf(modulePath, srcFile, text) {
  const demands = [];
  if (!/process\.argv\[1\]/.test(text)) return demands;
  for (const m of text.matchAll(/\bcase\s+"([^"]+)"/g)) {
    const line = text.slice(0, m.index).split("\n").length;
    demands.push({ name: m[1], module: srcFile, via: `the case "${m[1]}" dispatcher line ${line} of ${modulePath}` });
  }
  const usage = text.match(/[Uu]sage:[^\n]*/);
  if (usage) {
    for (const m of usage[0].matchAll(/--([a-z][\w-]*)/g)) {
      demands.push({ name: `--${m[1]}`, module: srcFile, via: `the usage line of ${modulePath}` });
    }
  }
  return demands;
}

function deriveModuleSurfaces(ctx, surface, srcFile, module) {
  const modulePath = `${surface.name}/src/${srcFile}`;
  const moduleText = ctx.tree.read(modulePath);
  const consumers = consumersOf(ctx.tree, surface, module, ctx.reByModule, ctx.renderedNames);
  if (consumers.length) surface.consumedModules.add(srcFile);
  for (const consumer of consumers) {
    for (const symbol of consumer.symbols) {
      attributeSymbol({ surface, module, moduleText, modulePath, symbol, consumerPath: consumer.path, ownerOf: ctx.ownerOf });
    }
  }
  surface.cliDemands.push(...cliDemandsOf(modulePath, srcFile, moduleText));
}

function deriveFolderSurfaces(tree, folderDefs, renderedNames) {
  const surfaces = new Map(folderDefs.map((f) => [f.name, newSurface(f)]));
  const ctx = { tree, reByModule: referenceReMap(surfaces), renderedNames, ownerOf: ownerFolderLookup(surfaces) };
  for (const surface of surfaces.values()) {
    for (let i = 0; i < surface.srcFiles.length; i++) {
      deriveModuleSurfaces(ctx, surface, surface.srcFiles[i], surface.moduleNames[i]);
    }
  }
  return surfaces;
}

function realTree() {
  const paths = repoFiles([], ROOT);
  const cache = new Map();
  return {
    paths,
    read(path) {
      if (!cache.has(path)) {
        try {
          cache.set(path, readFileSync(join(ROOT, path), "utf8"));
        } catch {
          cache.set(path, "");
        }
      }
      return cache.get(path);
    },
  };
}

let serviceSurfacesCache = null;
function serviceSurfaces() {
  if (!serviceSurfacesCache) {
    const folderDefs = serviceFolders().map((name) => ({ name, srcFiles: readdirSync(join(ROOT, name, "src")) }));
    serviceSurfacesCache = deriveFolderSurfaces(realTree(), folderDefs, new Set(modules()));
  }
  return serviceSurfacesCache;
}

function interfaceSectionOf(readmeText, folder) {
  const start = readmeText.indexOf(INTERFACE_SECTION);
  assert.ok(start !== -1, `${folder}/README.md has no ${INTERFACE_SECTION} section (ADR-0031)`);
  const next = readmeText.indexOf("\n## ", start + 1);
  return readmeText.slice(start, next === -1 ? undefined : next);
}

function assertInterfaceCovers(folder, sectionText, demands, rationale) {
  for (const demand of demands) {
    assert.ok(
      sectionText.includes(demand.name),
      `${folder}/README.md's ${INTERFACE_SECTION} section does not name "${demand.name}" — derived from ${demand.module}: ${demand.via}. ${rationale}`,
    );
  }
}

const SYMBOL_DEMAND_RATIONALE = "every symbol an outside consumer imports is the folder's public surface (ADR-0031) — name it in the contract, or shrink the consumer set";
const CLI_DEMAND_RATIONALE = "a renamed or dropped subcommand or flag must be renamed in the contract too (ADR-0031)";

test("the Interface section names every module file under src/ — the inventory spine covers rendered templates too, because the glob is src/* and never src/*.mjs (tui-run's only source is the rendered tui.mts.tpl, ADR-0030)", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = interfaceSectionOf(readmes.get(`${surface.name}/README.md`).toString("utf8"), surface.name);
    for (const srcFile of surface.srcFiles) {
      assert.ok(
        section.includes(srcFile),
        `${surface.name}/README.md's ${INTERFACE_SECTION} section does not name ${surface.name}/src/${srcFile} — the section is the folder's inventory spine: every module file the folder ships is named, whatever its extension (ADR-0031; a src/*.mjs glob would have missed the rendered template). Recipe: ${GUIDE}`,
      );
    }
  }
});

test("every public entry point the mechanical derivation finds is named in the Interface section — the derivation reads static imports in tracked .mts/.ts/.mjs sources and .tpl render templates, import lines a render script prints as heredoc text, and bash dynamic-import property reads where the importing file names exactly one shipped module; it attributes a re-exported symbol to the module that declares it and fails loudly on a consumer reference it cannot classify (ADR-0031)", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = interfaceSectionOf(readmes.get(`${surface.name}/README.md`).toString("utf8"), surface.name);
    const demands = [...surface.symbolDemands].map(([name, d]) => ({ name, module: d.module, via: `imported by ${[...d.via].sort().join(", ")}` }));
    assertInterfaceCovers(surface.name, section, demands, SYMBOL_DEMAND_RATIONALE);
  }
});

test("every case-token subcommand and usage-line flag of a shipped CLI module is named in the Interface section (ADR-0031)", () => {
  const surfaces = serviceSurfaces();
  const readmes = readAllFiles(ROOT, [...surfaces.keys()].map((f) => `${f}/README.md`));
  for (const surface of surfaces.values()) {
    const section = interfaceSectionOf(readmes.get(`${surface.name}/README.md`).toString("utf8"), surface.name);
    assertInterfaceCovers(surface.name, section, surface.cliDemands, CLI_DEMAND_RATIONALE);
  }
});

test("the derived interface surface is non-empty for every folder — zero consumed modules, zero derived symbols and no shipped CLI is exactly what a renamed-away source looks like, and the guard must refuse it instead of passing green (ADR-0031)", () => {
  for (const surface of serviceSurfaces().values()) {
    assert.ok(
      surface.srcFiles.length >= 1,
      `${surface.name}/src/ matches zero files — the inventory glob is src/*, never src/*.mjs, and a folder whose sources the glob cannot see is a vacuous contract (ADR-0031)`,
    );
    const derived = new Set([...surface.consumedModules, ...surface.symbolDemands.keys(), ...surface.cliDemands.map((c) => c.name)]);
    assert.ok(
      derived.size >= 1,
      `${surface.name}'s derived interface surface is empty — no file outside ${surface.name}/ consumes any of its modules, nothing imports its symbols, and no module dispatches a CLI; a folder with nothing to name either lost its sources to a rename or never had a reason to be a folder (ADR-0031)`,
    );
  }
});

function syntheticSurfaces(files, folderDefs) {
  return deriveFolderSurfaces({ paths: Object.keys(files), read: (p) => files[p] ?? "" }, folderDefs, new Set());
}

test("fixture: a named import is a public entry point — both imported symbols are demanded, attributed to their module and sourced to the consumer file", () => {
  const surfaces = syntheticSurfaces(
    { "fx/src/m.mjs": "export const a = 1;\nexport const b = 2;\n", "app.mjs": "import { a, b } from \"./fx/src/m.mjs\";\n" },
    [{ name: "fx", srcFiles: ["m.mjs"] }],
  );
  const fx = surfaces.get("fx");
  assert.deepEqual([...fx.symbolDemands.keys()].sort(), ["a", "b"]);
  assert.equal(fx.symbolDemands.get("a").module, "m.mjs");
  assert.deepEqual([...fx.symbolDemands.get("a").via], ["app.mjs"]);
});

test("fixture: default and namespace imports are public entry points too — the derivation demands the consumer's binding and never needs the module to name its default export", () => {
  const surfaces = syntheticSurfaces(
    {
      "fx/src/m.mjs": "export default () => 1;\n",
      "fx/src/n.mjs": "export const named = 2;\nexport const other = 3;\n",
      "app.mjs": "import whatever from \"./fx/src/m.mjs\";\nimport d, { named } from \"./fx/src/n.mjs\";\nimport * as ns from \"./fx/src/n.mjs\";\n",
    },
    [{ name: "fx", srcFiles: ["m.mjs", "n.mjs"] }],
  );
  assert.deepEqual([...surfaces.get("fx").symbolDemands.keys()].sort(), ["d", "named", "ns", "whatever"]);
});

test("fixture: a barrel re-export attributes the symbol to the module that declares it, not to the re-exporting barrel — a consumer importing through the barrel is not a public entry point of the barrel's folder", () => {
  const surfaces = syntheticSurfaces(
    {
      "f1/src/barrel.mjs": "export { x } from \"../../f2/src/impl.mjs\";\n",
      "f2/src/impl.mjs": "export const x = 1;\n",
      "app.mjs": "import { x } from \"./f1/src/barrel.mjs\";\n",
    },
    [
      { name: "f1", srcFiles: ["barrel.mjs"] },
      { name: "f2", srcFiles: ["impl.mjs"] },
    ],
  );
  assert.deepEqual([...surfaces.get("f1").symbolDemands.keys()], []);
  assert.deepEqual([...surfaces.get("f2").symbolDemands.keys()], ["x"]);
  assert.equal(surfaces.get("f2").symbolDemands.get("x").module, "impl.mjs");
  assert.deepEqual([...surfaces.get("f2").symbolDemands.get("x").via], ["app.mjs"]);
});

test("fixture: a shipped CLI's case tokens and usage-line flags are demanded together, and a token dropped from the contract fails naming that token, its module and its case line", () => {
  const surfaces = syntheticSurfaces(
    {
      "cli/src/tool.mjs": [
        "export function run() {}",
        "if (process.argv[1]) {",
        "  switch (process.argv[2]) {",
        "    case \"zap\": run(); break;",
        "    case \"zoom\": break;",
        "    default: process.stderr.write(\"usage: tool.mjs <zap|zoom> [--dry-run] [--mode X]\\n\"); process.exit(2);",
        "  }",
        "}",
      ].join("\n"),
    },
    [{ name: "cli", srcFiles: ["tool.mjs"] }],
  );
  const cli = surfaces.get("cli");
  assert.deepEqual(cli.cliDemands.map((d) => d.name).sort(), ["--dry-run", "--mode", "zap", "zoom"]);
  assertInterfaceCovers("cli", `${INTERFACE_SECTION}\n\n\`zap\`, \`zoom\`, \`--dry-run\`, \`--mode\`\n`, cli.cliDemands, CLI_DEMAND_RATIONALE);
  assert.throws(
    () => assertInterfaceCovers("cli", `${INTERFACE_SECTION}\n\n\`zoom\`, \`--dry-run\`, \`--mode\`\n`, cli.cliDemands, CLI_DEMAND_RATIONALE),
    /does not name "zap" — derived from tool\.mjs: the case "zap" dispatcher line 4 of cli\/src\/tool\.mjs/,
  );
});

test("fixture: an export nothing outside the folder imports is not demanded — the section stays curated, never an export dump (ADR-0031)", () => {
  const surfaces = syntheticSurfaces(
    { "fx/src/m.mjs": "export const used = 1;\nexport const unused = 2;\n", "app.mjs": "import { used } from \"./fx/src/m.mjs\";\n" },
    [{ name: "fx", srcFiles: ["m.mjs"] }],
  );
  assert.deepEqual([...surfaces.get("fx").symbolDemands.keys()], ["used"]);
});
