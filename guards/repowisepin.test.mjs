import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const ROOT = resolve(import.meta.dirname, "..");
const TPL_REL = "bin/lib/slice/tpl/Dockerfile.afk.tpl";
const TPL = join(ROOT, TPL_REL);
const PIN_LIB = join(ROOT, "bin", "lib", "repowisepin.sh");
const IMAGEBUILD = join(ROOT, "bin", "lib", "image", "imagebuild.sh");
const GOLDEN = join(ROOT, "harness", "fixtures", "templates", "Dockerfile.afk.golden");
const RENDERED = join(ROOT, ".sandcastle", "Dockerfile.afk");
const WORKFLOW = join(ROOT, ".github", "workflows", "quality-gate.yml");
const SEMVER = "[0-9]+\\.[0-9]+\\.[0-9]+";
const ARG_LINE = new RegExp(`^ARG RW_VERSION=(${SEMVER})$`, "gm");
const LITERALS = [new RegExp(`repowise==${SEMVER}`), new RegExp(`RW_VERSION=${SEMVER}`)];
const SCANNED = /\.(sh|mjs|yml|tpl)$|^\.githooks\/[^/]+$/;
const decl = (v) => `ARG RW_VERSION=${v}\n`;
const ALLOWANCES = new Map([[TPL_REL, "the one declaration — the image template owns the pin"]]);

const templatePin = () => {
  const found = [...readFileSync(TPL, "utf8").matchAll(ARG_LINE)];
  assert.equal(found.length, 1, `${TPL_REL} must declare ARG RW_VERSION exactly once`);
  return found[0][1];
};

function bash(script, { cwd = tmpdir(), env = {} } = {}) {
  return spawnSync("bash", ["--noprofile", "--norc", "-euo", "pipefail", "-c", script], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, BASH_ENV: "", LIB: PIN_LIB, ...env },
  });
}

function withTpl(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), "rwpin-"));
  try {
    const tpl = join(dir, "Dockerfile.afk.tpl");
    writeFileSync(tpl, content);
    return fn(tpl);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the image template declares the repowise pin once as an anchored ARG and keeps the install and drift guard reading it", () => {
  const tpl = readFileSync(TPL, "utf8");
  templatePin();
  assert.doesNotMatch(tpl, /^\s+RW_VERSION=/m, "no in-body assignment may shadow the ARG");
  assert.match(tpl, /pip install [^\n]*"repowise==\$\{RW_VERSION\}"/, "the install reads the ARG through Docker substitution");
  assert.match(tpl, /case "\$RW_ACTUAL" in \*"version \$\{RW_VERSION\}"\*\)/, "the build refuses a repowise whose version drifts from the ARG");
});

test("repowise_pin returns the template's pin from a cwd outside the repo", () => {
  const r = bash('source "$LIB" && repowise_pin');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), templatePin());
});

test("repowise_pin refuses a missing, duplicated or malformed pin with a named error and no output", () => {
  const cases = [
    ["missing", "FROM x\nRUN true\n", /no "ARG RW_VERSION=" line/],
    ["duplicated", decl("1.2.3") + decl("1.2.4"), /2 "ARG RW_VERSION=" lines/],
    ["malformed", decl("latest"), /malformed pin line/],
    ["trailing junk", decl("1.2.3 "), /malformed pin line/],
  ];
  for (const [name, content, err] of cases) {
    withTpl(content, (tpl) => {
      const r = bash('source "$LIB" && repowise_pin', { env: { REPOWISE_PIN_TPL: tpl } });
      assert.notEqual(r.status, 0, `${name} must fail`);
      assert.equal(r.stdout, "", `${name} must print nothing a caller could install`);
      assert.match(r.stderr, err, `${name} must name the cause`);
    });
  }
  const unreadable = bash('source "$LIB" && repowise_pin', { env: { REPOWISE_PIN_TPL: join(tmpdir(), "rwpin-absent.tpl") } });
  assert.notEqual(unreadable.status, 0);
  assert.match(unreadable.stderr, /cannot read/);
});

test("repowise_install_hint prints the derived pin, and still prints a usable line when the pin is unreadable", () => {
  const ok = bash('source "$LIB" && repowise_install_hint');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), `uv tool install repowise==${templatePin()}`);
  withTpl("FROM x\n", (tpl) => {
    const r = bash('source "$LIB" && repowise_install_hint', { env: { REPOWISE_PIN_TPL: tpl } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^uv tool install repowise \(/);
    assert.doesNotMatch(r.stdout, /repowise==/);
  });
});

test("the extractor file carries no version literal and sourcing it has no side effect", () => {
  assert.doesNotMatch(readFileSync(PIN_LIB, "utf8"), /\b\d+\.\d+\.\d+\b/);
  const r = bash('source "$LIB"');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout + r.stderr, "");
});

test("repowise_ci_pin delegates to the extractor and the smoke verifies the pin offline", () => {
  const lib = readFileSync(IMAGEBUILD, "utf8");
  const fn = lib.slice(lib.indexOf("repowise_ci_pin() {"), lib.indexOf("image_smoke_afk() {"));
  assert.match(fn, /^repowise_ci_pin\(\) \{\n  repowise_pin\n\}/, "the pin helper is a delegate");
  assert.doesNotMatch(fn, /\d+\.\d+\.\d+/, "the delegate carries no version literal");
  const r = bash('source "$LIB" && repowise_ci_pin', { env: { LIB: IMAGEBUILD } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), templatePin());
  const smoke = lib.slice(lib.indexOf("image_smoke_afk() {"), lib.indexOf("image_ensure() {"));
  assert.match(smoke, /--network none --entrypoint sh/, "the repowise smoke run must be network-isolated — the offline proof is the point (#512)");
  assert.match(smoke, /-e REPOWISE_EXPECT="\$rw_pin"/, "the smoke passes the derived pin into the container");
  assert.match(smoke, /\[\[ -n "\$rw_pin" \]\]/, "the smoke refuses an empty expectation");
  assert.match(smoke, /case "\$\(repowise --version 2>&1\)" in \*"version \$REPOWISE_EXPECT"\*\)/, "the smoke refuses a repowise whose version drifts from the pin");
  assert.match(smoke, /repowise init/, "the smoke proves repowise init works offline (the report ingest's prerequisite)");
  assert.match(smoke, /test -f \.repowise\/config\.yaml/, "the smoke checks the init marker the report keys on");
});

test("the workflow derives its install pin from the template instead of declaring one", () => {
  const yml = readFileSync(WORKFLOW, "utf8");
  assert.doesNotMatch(yml, /REPOWISE_VERSION/);
  assert.match(yml, /source bin\/lib\/repowisepin\.sh/);
  assert.match(yml, /"repowise==\$RW"/);
});

test("generated copies carry the template's pin", () => {
  const pin = templatePin();
  const golden = readFileSync(GOLDEN, "utf8").match(new RegExp(ARG_LINE.source, "m"));
  assert.ok(golden, "the frozen golden carries the ARG line");
  assert.equal(golden[1], pin, "a stale golden means the template moved without its frozen render");
  if (existsSync(RENDERED)) {
    const rendered = readFileSync(RENDERED, "utf8").match(new RegExp(ARG_LINE.source, "m"));
    assert.ok(rendered, "the rendered .sandcastle/Dockerfile.afk carries the ARG line");
    assert.equal(rendered[1], pin, "the rendered Dockerfile is stale — re-render it from the template");
  }
});

test("the pin literal lives in exactly one tracked source — the image template", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const findings = [];
  for (const rel of tracked) {
    if (!SCANNED.test(rel) || ALLOWANCES.has(rel) || !existsSync(join(ROOT, rel))) continue;
    readFileSync(join(ROOT, rel), "utf8").split("\n").forEach((line, i) => {
      if (LITERALS.some((re) => re.test(line))) findings.push(`${rel}:${i + 1}`);
    });
  }
  assert.deepEqual(
    findings,
    [],
    `a repowise version literal outside ${TPL_REL} (the canonical site): derive it through bin/lib/repowisepin.sh; a deliberate exception is a named entry in ALLOWANCES with its reason, never a bypass`,
  );
});
