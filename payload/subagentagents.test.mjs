/**
 * Seam: .sandcastle/.pi/extensions/subagent/agents.ts — the registry rules the
 * subagent tool's refusals depend on: the two discovery scopes and the walk-up,
 * the frontmatter contract, the file-selection and skip rules, the non-fatal
 * failure paths, same-name collision precedence, and formatAgentList.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cpTree } from "../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions", "subagent", "agents.ts");
const stripSkip = process.features.typescript === "strip" ? false : "node has no native type stripping";
const rootSkip =
  typeof process.getuid === "function" && process.getuid() === 0 ? "permission bits do not deny root a read" : false;

const box = mkdtempSync(join(tmpdir(), "subagent-agents-"));
const pkg = join(box, "subagent");

writeFileSync(join(box, "package.json"), JSON.stringify({ type: "module" }));
mkdirSync(pkg, { recursive: true });
cpTree(SRC, join(pkg, "agents.ts"));

const STUB = `export const CONFIG_DIR_NAME = ".pi";
export function getAgentDir() { return process.env.SUBAGENT_AGENTS_HOME; }
function parseValue(raw) {
  if (raw.startsWith("[") && raw.endsWith("]")) return raw.slice(1, -1).split(",").map((s) => s.trim());
  if (raw.startsWith("{") && raw.endsWith("}")) return {};
  if (/^-?\\d+(\\.\\d+)?$/.test(raw)) return Number(raw);
  return raw;
}
export function parseFrontmatter(text) {
  const m = text.match(/^---\\n([\\s\\S]*?)\\n---\\n?([\\s\\S]*)$/);
  if (!m) return { frontmatter: {}, body: text };
  const frontmatter = {};
  for (const line of m[1].split("\\n")) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    frontmatter[line.slice(0, at).trim()] = parseValue(line.slice(at + 1).trim());
  }
  return { frontmatter, body: m[2] };
}
`;

const stubDir = join(box, "node_modules", "@earendil-works", "pi-coding-agent");
mkdirSync(stubDir, { recursive: true });
writeFileSync(
  join(stubDir, "package.json"),
  JSON.stringify({ type: "module", main: "index.mjs", exports: { ".": "./index.mjs" } }),
);
writeFileSync(join(stubDir, "index.mjs"), STUB);

let seq = 0;
function sandbox(label) {
  const dir = join(box, "cases", `${seq++}-${label}`);
  const home = join(dir, "home");
  const work = join(dir, "work");
  mkdirSync(join(home, "agents"), { recursive: true });
  mkdirSync(work, { recursive: true });
  process.env.SUBAGENT_AGENTS_HOME = home;
  return { home, work, userDir: join(home, "agents") };
}

function writeAgent(dir, file, frontmatter, body = "a body\n") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), `---\n${frontmatter}\n---\n${body}`);
}

let loaded = null;
async function agentsModule() {
  loaded ??= await import(pathToFileURL(join(pkg, "agents.ts")).href);
  return loaded;
}

async function discover(cwd, scope) {
  const { discoverAgents } = await agentsModule();
  return discoverAgents(cwd, scope);
}

test("surface: the box copy is the shipped module byte for byte, and its exports are pinned", { skip: stripSkip }, async () => {
  assert.ok(
    readFileSync(join(pkg, "agents.ts")).equals(readFileSync(SRC)),
    "the fixture must be a copy of the repo module made at test time, or the suite certifies a staging artifact",
  );
  const source = readFileSync(SRC, "utf8");
  const exported = [...source.matchAll(/^export (?:function|interface|type) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(
    exported,
    ["AgentConfig", "AgentDiscoveryResult", "AgentScope", "discoverAgents", "formatAgentList"],
    "the module's exported surface is load-bearing for five type-only dependents — an addition or rename is a considered change, not an accident",
  );
  const mod = await agentsModule();
  assert.equal(typeof mod.discoverAgents, "function", "discoverAgents stays the value import execute.ts calls");
  assert.equal(typeof mod.formatAgentList, "function", "formatAgentList stays exported (it has zero callers in this repo today)");
});

test("frontmatter: required string name and description, body as systemPrompt, malformed entries skipped", { skip: stripSkip }, async () => {
  const { userDir, work } = sandbox("frontmatter");
  writeAgent(userDir, "good.md", "name: pinned\ndescription: a pinned worker\ntools: [read, bash]\nmodel: p/m\nextra: ignored", "You are pinned.\n");
  writeAgent(userDir, "noname.md", "description: no name here");
  writeAgent(userDir, "nodesc.md", "name: nodescription");
  writeAgent(userDir, "numname.md", "name: 5\ndescription: a number is not a string");
  writeAgent(userDir, "listname.md", "name: [a, b]\ndescription: a list is not a string");
  writeFileSync(join(userDir, "nofront.md"), "just a body, with no fence around frontmatter\n");

  const { agents } = await discover(work, "user");
  assert.deepEqual(
    agents.map((a) => a.name),
    ["pinned"],
    "only a file carrying both string fields loads; a number or list name, a missing field, and a body with no --- block are all skipped",
  );
  const [pinned] = agents;
  assert.equal(pinned.description, "a pinned worker");
  assert.equal(pinned.systemPrompt, "You are pinned.\n", "the body below the frontmatter is the system prompt verbatim");
  assert.equal(pinned.model, "p/m");
  assert.deepEqual(pinned.tools, ["read", "bash"]);
  assert.equal(pinned.source, "user");
  assert.equal(pinned.filePath, join(userDir, "good.md"));
  assert.equal(pinned.extra, undefined, "extra frontmatter keys are ignored, not copied onto the agent");
});

test("tools: both YAML spellings normalize to a list; a malformed value yields undefined without a throw", { skip: stripSkip }, async () => {
  const { userDir, work } = sandbox("tools");
  writeAgent(userDir, "comma.md", "name: comma\ndescription: a comma string\ntools: read, bash");
  writeAgent(userDir, "array.md", "name: array\ndescription: a yaml array\ntools: [read, bash]");
  writeAgent(userDir, "blanks.md", "name: blanks\ndescription: blank entries are dropped\ntools: read,  , bash");
  writeAgent(userDir, "number.md", "name: number\ndescription: a number is not a list\ntools: 5");
  writeAgent(userDir, "map.md", "name: map\ndescription: a map is not a list\ntools: {read: true}");
  writeAgent(userDir, "blank.md", "name: blank\ndescription: a blank value is no tools\ntools: ");
  writeAgent(userDir, "none.md", "name: none\ndescription: no tools key at all");

  const { agents } = await discover(work, "user");
  const byName = new Map(agents.map((a) => [a.name, a]));
  assert.equal(byName.size, 7, "a malformed tools value must not stop its own agent, or the rest of the registry, from loading");
  assert.deepEqual(byName.get("comma").tools, ["read", "bash"], "the comma-string spelling is accepted");
  assert.deepEqual(byName.get("array").tools, ["read", "bash"], "the YAML-array spelling is accepted");
  assert.deepEqual(byName.get("blanks").tools, ["read", "bash"], "blank entries are dropped rather than kept as empty tool names");
  for (const name of ["number", "map", "blank", "none"]) {
    assert.equal(byName.get(name).tools, undefined, `${name}: anything else yields no tools rather than a throw`);
  }
});

test("selection: .md only, case-sensitive, directories and nested files skipped, symlinks accepted", { skip: stripSkip }, async () => {
  const { userDir, work } = sandbox("selection");
  writeAgent(userDir, "notes.txt", "name: text\ndescription: not markdown");
  writeAgent(userDir, "loud.MD", "name: loud\ndescription: uppercase extension");
  writeAgent(userDir, "plain.md", "name: plain\ndescription: a real markdown agent");
  mkdirSync(join(userDir, "dir.md"));
  writeAgent(join(userDir, "nested"), "deep.md", "name: deep\ndescription: must not be found by recursion");
  const target = join(work, "linked-target.md");
  writeFileSync(target, "---\nname: linked\ndescription: reached through a symlink\n---\nLinked body.\n");
  symlinkSync(target, join(userDir, "linked.md"));

  const { agents } = await discover(work, "user");
  assert.deepEqual(
    agents.map((a) => a.name).sort(),
    ["linked", "plain"],
    "a non-.md name, an uppercase extension, a directory ending in .md, and a nested file are all skipped; only a real .md or a symlink to one loads",
  );
  const linked = agents.find((a) => a.name === "linked");
  assert.equal(linked.filePath, join(userDir, "linked.md"), "the symlink is the agent's file path, not its target");
  assert.equal(linked.systemPrompt, "Linked body.\n");
});

test("non-fatal: a missing registry directory is no agents, not an error", { skip: stripSkip }, async () => {
  const { home, work } = sandbox("absent");
  process.env.SUBAGENT_AGENTS_HOME = join(home, "no-such-home");
  const result = await discover(work, "user");
  assert.deepEqual(result.agents, [], "a missing registry directory yields fewer agents, never a throw");
});

test("non-fatal: an unreadable directory and an unreadable file are skipped, never thrown", { skip: stripSkip || rootSkip }, async () => {
  const locked = sandbox("locked-dir");
  writeAgent(locked.userDir, "hidden.md", "name: hidden\ndescription: inside an unreadable registry");
  chmodSync(locked.userDir, 0o000);
  try {
    assert.deepEqual((await discover(locked.work, "user")).agents, [], "an unreadable registry directory is no agents, not a throw");
  } finally {
    chmodSync(locked.userDir, 0o700);
  }

  const partial = sandbox("locked-file");
  writeAgent(partial.userDir, "readable.md", "name: readable\ndescription: readable despite its neighbour");
  writeAgent(partial.userDir, "unreadable.md", "name: unreadable\ndescription: chmod blocks the read");
  chmodSync(join(partial.userDir, "unreadable.md"), 0o000);
  try {
    const { agents } = await discover(partial.work, "user");
    assert.deepEqual(
      agents.map((a) => a.name),
      ["readable"],
      "an unreadable file is skipped, never fatal: the readable agents in the same registry still load",
    );
  } finally {
    chmodSync(join(partial.userDir, "unreadable.md"), 0o600);
  }
});

test("user scope: reads only the user registry, yet still reports the project registry it found", { skip: stripSkip }, async () => {
  const { userDir, work } = sandbox("userscope");
  writeAgent(userDir, "u.md", "name: user-agent\ndescription: from the user registry");
  const projectDir = join(work, ".pi", "agents");
  writeAgent(projectDir, "p.md", "name: project-agent\ndescription: from the project registry");

  const { agents, projectAgentsDir } = await discover(work, "user");
  assert.deepEqual(agents.map((a) => [a.name, a.source]), [["user-agent", "user"]], "user scope must not merge the project registry");
  assert.equal(
    projectAgentsDir,
    projectDir,
    "the project registry is still reported under user scope — that asymmetry is current behaviour and must not drift silently",
  );
});

test("project scope: the walk-up finds the nearest ancestor registry and stops there", { skip: stripSkip }, async () => {
  const { work } = sandbox("walkup");
  writeAgent(join(work, ".pi", "agents"), "outer.md", "name: outer\ndescription: an ancestor registry");
  const near = join(work, "near");
  writeAgent(join(near, ".pi", "agents"), "inner.md", "name: inner\ndescription: the nearest registry");
  const deep = join(near, "deep");
  mkdirSync(deep, { recursive: true });

  const { agents, projectAgentsDir } = await discover(deep, "project");
  assert.deepEqual(agents.map((a) => [a.name, a.source]), [["inner", "project"]], "only the nearest ancestor's registry is read");
  assert.equal(projectAgentsDir, join(near, ".pi", "agents"));
});

test("project scope: a .pi/agents that is a file is a miss and the walk continues to a real registry above it", { skip: stripSkip }, async () => {
  const { work } = sandbox("filewalk");
  writeAgent(join(work, ".pi", "agents"), "above.md", "name: above\ndescription: the real registry above the file");
  const mid = join(work, "mid");
  mkdirSync(join(mid, ".pi"), { recursive: true });
  writeFileSync(join(mid, ".pi", "agents"), "a regular file where a registry directory is expected\n");
  const deep = join(mid, "deep");
  mkdirSync(deep, { recursive: true });

  const { agents, projectAgentsDir } = await discover(deep, "project");
  assert.deepEqual(agents.map((a) => a.name), ["above"], "a non-directory .pi/agents is a miss, and the walk continues upward");
  assert.equal(projectAgentsDir, join(work, ".pi", "agents"));
});

test("project scope: no registry anywhere yields no agents and a null project directory", { skip: stripSkip }, async () => {
  const { work } = sandbox("noregistry");
  const { agents, projectAgentsDir } = await discover(work, "project");
  assert.deepEqual(agents, [], "an absent project registry yields no agents, never a throw");
  assert.equal(projectAgentsDir, null, "the null project directory is what the details factory and the trust gate read");
});

test("both: user entries first, project second, and a same-name project agent wins the collision in place", { skip: stripSkip }, async () => {
  const { userDir, work } = sandbox("both");
  writeAgent(userDir, "a.md", "name: alpha\ndescription: user alpha");
  writeAgent(userDir, "b.md", "name: beta\ndescription: user beta");
  const projectDir = join(work, ".pi", "agents");
  writeAgent(projectDir, "b.md", "name: beta\ndescription: project beta");
  writeAgent(projectDir, "c.md", "name: gamma\ndescription: project gamma");

  const { agents } = await discover(work, "both");
  assert.deepEqual(agents.map((a) => a.name), ["alpha", "beta", "gamma"], "user entries are inserted first and the project overlay keeps the user entry's position");
  const beta = agents.find((a) => a.name === "beta");
  assert.equal(beta.source, "project", "a project agent wins a same-name collision");
  assert.equal(beta.filePath, join(projectDir, "b.md"), "the winning entry is the project file, not a merged one");
  assert.equal(beta.description, "project beta");
  assert.equal(agents.filter((a) => a.name === "beta").length, 1, "the collision collapses to one entry");
});

test("formatAgentList: the literal 'none', the capped list, and the remaining count", { skip: stripSkip }, async () => {
  const { formatAgentList } = await agentsModule();
  const agents = [
    { name: "a", description: "da", source: "user" },
    { name: "b", description: "db", source: "project" },
    { name: "c", description: "dc", source: "project" },
  ];
  assert.deepEqual(formatAgentList([], 5), { text: "none", remaining: 0 }, "an empty registry renders the literal 'none' the refusals quote");
  assert.deepEqual(formatAgentList(agents.slice(0, 2), 5), { text: "a (user): da; b (project): db", remaining: 0 });
  assert.deepEqual(
    formatAgentList(agents, 2),
    { text: "a (user): da; b (project): db", remaining: 1 },
    "'remaining' is the count a refusal turns into '+N more'",
  );
  assert.deepEqual(formatAgentList(agents, 0), { text: "", remaining: 3 }, "maxItems 0 lists nothing and counts every entry as remaining");
});

test.after(() => rmSync(box, { recursive: true, force: true }));
