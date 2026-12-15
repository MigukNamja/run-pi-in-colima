import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SCRIPT = resolve(import.meta.dirname, "..", "..", "..", ".github", "scripts", "dependency-check.mjs");
export const REPO = "OWNER/REPO";
export const MARKER = "dependency-check:";
export const OLD = "2020-01-01T00:00:00Z";

const TOOLS = [
  "bash|apt|-|-|-|bash|-|-|-|-",
  "pi|external|PI_CLI_PKG|-|-|-|-|-|-|-",
  "rg|release|15.2.0|15.2.0|BurntSushi/ripgrep|rg.tar.gz|rg|a|b|-",
  "fd|release|10.5.0|v10.5.0|sharkdp/fd|fd.tar.gz|fd|a|b|-",
  "zanity|binary|0.7.19|v0.7.19|benomahony/zanity|zanity-linux|-|a|b|-",
  "gitleaks|custom|GITLEAKS_VERSION|-|-|-|-|-|-|version",
  "repowise|custom|RW_VERSION|-|-|-|-|-|-|-",
].join("\n");
const PKG = { devDependencies: { "pkg-exact": "1.0.0", "pkg-ranged": "^1.0.0" } };
const LOCK = { packages: { "node_modules/pkg-exact": { version: "1.0.0" }, "node_modules/pkg-ranged": { version: "1.0.0" } } };

export const release = (tag, at = OLD) => ({ body: { tag_name: tag, published_at: at } });
export const baseWorld = () => ({
  reads: {
    "repos/BurntSushi/ripgrep/releases/latest": release("15.2.0"),
    "repos/sharkdp/fd/releases/latest": release("v10.5.0"),
    "repos/benomahony/zanity/releases/latest": release("v0.7.19"),
  },
  npm: { "pkg-exact": { body: "1.0.0\n" }, "pkg-ranged": { body: "1.0.0\n" } },
  tickets: [],
  searchOk: true,
  writesOk: true,
});

/**
 * A stand-in for gh and npm answering from one recorded world, and a manifest of
 * the shape this repo carries. Everything the checker reads is a fixture here;
 * nothing reaches the network.
 */
export function dependencySandbox() {
  const dir = mkdtempSync(join(tmpdir(), "dependency-check-"));
  mkdirSync(join(dir, "vito", "cezar", "lib"), { recursive: true });
  writeFileSync(join(dir, "vito", "cezar", "lib", "tools.list"), `${TOOLS}\n`);
  writeFileSync(join(dir, "package.json"), JSON.stringify(PKG));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify(LOCK));
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const world = JSON.parse(fs.readFileSync(process.env.DC_WORLD, "utf8"));
fs.appendFileSync(process.env.DC_RECORD, JSON.stringify(args) + "\\n");
const url = args[0] === "api" ? args[1] : "";
if (url.startsWith("search/")) {
  if (!world.searchOk) { process.stderr.write("gh: simulated search outage\\n"); process.exit(1); }
  process.stdout.write(JSON.stringify([{ total_count: world.tickets.length, items: world.tickets }]) + "\\n");
  process.exit(0);
}
const hit = world.reads[url];
if (hit && hit.status) { process.stderr.write(hit.stderr || "gh: simulated failure\\n"); process.exit(hit.status); }
if (hit) { process.stdout.write(typeof hit.body === "string" ? hit.body : JSON.stringify(hit.body)); process.exit(0); }
if (args[0] === "issue" && ["create", "edit", "close", "reopen"].includes(args[1])) {
  if (!world.writesOk || (world.refuse ?? []).includes(args[1])) { process.stderr.write("gh: simulated write refusal\\n"); process.exit(1); }
  process.exit(0);
}
process.stderr.write("stub gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
  writeFileSync(join(dir, "npm"), `#!/usr/bin/env node
const fs = require("fs");
if (!process.env.npm_config_cache) { process.stderr.write("npm error code ENOENT npm error syscall mkdir '/home/cezar/.npm'\\n"); process.exit(1); }
const world = JSON.parse(fs.readFileSync(process.env.DC_WORLD, "utf8"));
const pkg = process.argv[3];
fs.appendFileSync(process.env.DC_RECORD, JSON.stringify(["npm", ...process.argv.slice(2)]) + "\\n");
const hit = world.npm[pkg];
if (hit && hit.status) { process.stderr.write(hit.stderr || "npm: simulated failure\\n"); process.exit(hit.status); }
if (hit) { process.stdout.write(hit.body); process.exit(0); }
process.stderr.write("stub npm: unexpected package " + pkg + "\\n");
process.exit(2);
`, { mode: 0o755 });
  return dir;
}

export const stubEnv = (dir) => ({ ...process.env, DC_WORLD: join(dir, "world.json"), DC_RECORD: join(dir, "calls.jsonl") });

export function run(dir, world, extra = [], env = stubEnv(dir)) {
  writeFileSync(join(dir, "world.json"), JSON.stringify(world));
  const r = spawnSync(process.execPath, [SCRIPT, "--root", dir, "--repo", REPO, "--gh", join(dir, "gh"), "--npm", join(dir, "npm"), ...extra], { cwd: dir, encoding: "utf8", env });
  return { ...r, verdict: `status=${r.status}\n${r.stderr}${r.stdout}` };
}

export function runUsage(dir, args) {
  const isolated = { PATH: join(dir, "no-bin"), HOME: dir, GH_CONFIG_DIR: join(dir, "no-credentials"), DC_WORLD: join(dir, "world.json"), DC_RECORD: join(dir, "calls.jsonl") };
  return spawnSync(process.execPath, [SCRIPT, "--gh", join(dir, "gh"), "--npm", join(dir, "npm"), ...args], { cwd: dir, encoding: "utf8", env: isolated });
}

export const calls = (dir) => readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
export const writes = (dir, sub) => calls(dir).filter((c) => c[0] === "issue" && c[1] === sub);
export const ticket = (number, name, { state = "OPEN", version = "" } = {}) => ({
  number: String(number), state: state.toLowerCase(), body: `a ticket for \`${version}\`\n\n${MARKER} ${name}\n`,
});
export const cleanUp = (dir) => rmSync(dir, { recursive: true, force: true });