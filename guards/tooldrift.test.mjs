import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./cezarinstall-fixture.mjs";

const MANIFEST = [
  "bash|apt|-|-|-|bash|-|-|-|-",
  "rg|release|16.0.0|16.0.0|BurntSushi/ripgrep|a|-|-|-|-",
  "fd|release|10.5.2|v10.5.2|sharkdp/fd|a|-|-|-|-",
  "zanity|binary|0.7.33|v0.7.33|benomahony/zanity|a|-|-|-|-",
  "gitleaks|custom|GITLEAKS_VERSION|-|-|-|-|-|-|version",
  "pi|external|PI_CLI_PKG|-|-|-|-|-|-|-",
].join("\n") + "\n";

const CURRENT = { rg: "ripgrep 16.0.0 (rev 669cb4c)", fd: "fd 10.5.2", zanity: "zanity 0.7.33" };

function fixture({ versions = CURRENT, manifest = MANIFEST, env = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), "tooldrift-"));
  const lib = join(base, "lib");
  const bin = join(base, "bin");
  mkdirSync(lib, { recursive: true });
  mkdirSync(bin, { recursive: true });
  for (const f of ["tools.sh", "tooldrift.sh"]) {
    const dst = join(lib, f);
    writeFileSync(dst, readFileSync(join(ROOT, "vito/cezar/lib", f), "utf8"));
    chmodSync(dst, 0o755);
  }
  if (manifest !== null) writeFileSync(join(lib, "tools.list"), manifest);
  for (const [name, out] of Object.entries(versions)) {
    if (out === null) continue;
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "${out}"\n`);
    chmodSync(path, 0o755);
  }
  const path = { PATH: `${bin}:/usr/bin:/bin`, ...env };
  const run = (cwd = base) => spawnSync("bash", [join(lib, "tooldrift.sh")], { cwd, env: path, encoding: "utf8" });
  return { base, bin, lib, run };
}

test("a container matching the manifest passes, and says how much it judged", () => {
  const r = fixture().run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /3 pinned row\(s\) judged, all match/);
});

test("a tool older than its pin is refused by name, with the copy PATH resolved to", () => {
  const { run, bin } = fixture({ versions: { ...CURRENT, zanity: "zanity 0.7.31" } });
  const r = run();
  assert.equal(r.status, 1, "a stale tool must refuse the run");
  assert.match(r.stdout, /zanity is 0\.7\.31, vito\/cezar\/lib\/tools\.list pins 0\.7\.33/);
  assert.match(r.stdout, new RegExp(join(bin, "zanity")), "the refusal names the copy PATH resolved to");
  assert.match(r.stdout, /vito\/cezar-image\/build\.sh/, "the refusal names the repair");
});

test("a pinned tool the container does not have is refused, not passed over", () => {
  const r = fixture({ versions: { ...CURRENT, fd: null } }).run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /fd is missing from this container, vito\/cezar\/lib\/tools\.list pins 10\.5\.2/);
});

test("one stale tool is reported alongside the others, not only the first", () => {
  const r = fixture({ versions: { ...CURRENT, rg: "ripgrep 9.9.9", zanity: "zanity 0.7.31" } }).run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /rg is 9\.9\.9, vito\/cezar\/lib\/tools\.list pins 16\.0\.0/);
  assert.match(r.stdout, /zanity is 0\.7\.31, vito\/cezar\/lib\/tools\.list pins 0\.7\.33/);
});

test("a tool that prints no version at all is refused, not read as a match", () => {
  const r = fixture({ versions: { ...CURRENT, fd: "" } }).run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /fd is no version, vito\/cezar\/lib\/tools\.list pins 10\.5\.2/);
});

test("rows whose pin is a build-time value or absent are skipped rather than refused", () => {
  const r = fixture().run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const named = r.stdout.split("\n").filter((l) => /^tooldrift: (bash|gitleaks|pi)\b/.test(l));
  assert.deepEqual(named, [], "apt rows carry no pin and the custom and external ARGs are not judged at run start");
  assert.match(r.stdout, /3 pinned row\(s\) judged/, "only the three literal-version rows are counted");
});

test("a custom row is judged once its build-time value is visible to the run", () => {
  const r = fixture({ versions: { ...CURRENT, gitleaks: "gitleaks 8.1.1" }, env: { GITLEAKS_VERSION: "8.9.9" } }).run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /gitleaks is 8\.1\.1, vito\/cezar\/lib\/tools\.list pins 8\.9\.9/);
});

test("a manifest naming no version at all refuses rather than passing silently", () => {
  const r = fixture({ manifest: "bash|apt|-|-|-|bash|-|-|-|-\n" }).run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no row of vito\/cezar\/lib\/tools\.list names a version to judge/);
});

test("an unreadable manifest refuses rather than passing", () => {
  const { run, lib } = fixture();
  rmSync(join(lib, "tools.list"));
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /vito\/cezar\/lib\/tools\.list is unreadable/);
});

test("every row of the shipped manifest carrying a runtime pin is judged", () => {
  const text = readFileSync(join(ROOT, "vito/cezar/lib/tools.list"), "utf8");
  const rows = text.split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.split("|"));
  const env = { GITLEAKS_VERSION: "8.9.9", RW_VERSION: "9.9.9", PI_CLI_PKG: "1.0.0@9.9.9", MARKDOWN_VERSION: "9.9.9" };
  const versions = Object.fromEntries(rows.filter(([, kind]) => kind !== "apt").map(([name]) => [name, `${name} 0.0.1`]));
  const { run } = fixture({ manifest: text, versions, env });
  const r = run();
  assert.equal(r.status, 1, "every stub reports 0.0.1, so every judged row must refuse");
  const expected = rows.filter(([, kind]) => kind !== "apt").map(([name]) => name);
  assert.ok(expected.length > 0, "the shipped manifest must carry at least one runtime pin for this check to mean anything");
  for (const name of expected) assert.match(r.stdout, new RegExp(`${name} is 0\\.0\\.1`), `${name} carries a runtime pin and was not judged`);
  assert.match(r.stdout, /16\.0\.0/, "a literal pin is reported");
  assert.equal(r.stdout.match(/pinned row\(s\) judged/g), null, "a refused run reports rows, not a clean count");
});

test("the afk-ticket tooldrift node runs this script before any work and ends a stale container in environment", () => {
  const yaml = readFileSync(join(ROOT, "vito/cezar/afk-ticket.yaml"), "utf8");
  const block = yaml.split(/^  - id: /m).find((b) => b.startsWith("tooldrift\n"));
  assert.ok(block, "afk-ticket.yaml has no tooldrift node");
  assert.match(block, /command: 'bash "\$PWD\/vito\/cezar\/lib\/tooldrift\.sh"'/);
  assert.match(block, /\n {4}decision: true\n/);
  const edges = [...yaml.matchAll(/^ {2}- \{ from: (\w+)\.(\w+), to: (\w+) \}$/gm)].map((m) => `${m[1]}.${m[2]}>${m[3]}`);
  for (const e of ["alreadydone.fail>tooldrift", "tooldrift.pass>basecheck", "tooldrift.fail>environment"]) assert.ok(edges.includes(e), `missing edge ${e}`);
  assert.ok(!edges.includes("alreadydone.fail>deps"), "no work may start before the container is judged");
});