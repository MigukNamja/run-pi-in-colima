import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, chmodSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { spawnSync, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(import.meta.dirname, "../../..");
const GATE = join(ROOT, ".github/scripts/zanityledger.mjs");
const EXPORT = join(ROOT, "scripts/zanityexport.mjs");
const ENTRY = { rule: "vague-error", path: "a.py", unit_name: "f", unit_hash: "h1", message: "m", labelled_at: "t" };
const SRC = "def f():\n    raise ValueError('x')\n";
const REMOVED = [ENTRY];
const SRC_WITHOUT_UNIT = "def g():\n    pass\n";

const git = (cwd, words) => spawnSync("git", words, { cwd, encoding: "utf8" });

function fakeZanity(dir, { status = 0, findings = [] } = {}) {
  const bin = join(dir, "fakezanity.mjs");
  writeFileSync(bin, `#!/usr/bin/env node\nif (${status} === 74) process.stderr.write("could not use its answer store\\n");\nprocess.stdout.write(${JSON.stringify(JSON.stringify(findings))});\nprocess.exit(${status});\n`);
  chmodSync(bin, 0o755);
  return bin;
}

function makeRepo(ledgerBase, ledgerHead, { urls = "", files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zledger-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  writeFileSync(join(dir, "a.py"), SRC);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  writeFileSync(join(dir, "zanity.toml"), urls);
  if (ledgerBase) writeFileSync(join(dir, ".zanity-confirmed.json"), JSON.stringify(ledgerBase));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]).stdout.trim();
  if (ledgerHead) writeFileSync(join(dir, ".zanity-confirmed.json"), JSON.stringify(ledgerHead));
  else if (ledgerBase) rmSync(join(dir, ".zanity-confirmed.json"));
  return { dir, base };
}

const gate = (r, env = {}) =>
  spawnSync("node", [GATE], { cwd: r.dir, encoding: "utf8", env: { ...process.env, VERIFY_BASE: r.base, ...env } });

const gateAsync = (r, env = {}) =>
  new Promise((ok) => {
    const c = spawn("node", [GATE], { cwd: r.dir, env: { ...process.env, VERIFY_BASE: r.base, ...env } });
    let stderr = "";
    c.stderr.on("data", (d) => { stderr += d; });
    c.on("close", (status) => ok({ status, stderr }));
  });

const deadUrls = '[infer]\nurl = "http://127.0.0.1:1"\n[semantic]\nurl = "http://127.0.0.1:1"\n';

async function withServer(fn) {
  const srv = createServer((q, s) => s.end("ok"));
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    return await fn(`[infer]\nurl = "${url}"\n[semantic]\nurl = "${url}"\n`);
  } finally { srv.close(); }
}

test("an open entry refuses a push that never touches its file and names rule, path and function", () => {
  const r = makeRepo([ENTRY], [ENTRY], { urls: deadUrls });
  writeFileSync(join(r.dir, "other.txt"), "x");
  const out = gate(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /vague-error at a\.py in f/);
});

test("unreachable servers with an empty ledger pass with one loud skip per layer", () => {
  const r = makeRepo(null, null, { urls: deadUrls });
  const out = gate(r);
  assert.equal(out.status, 0);
  assert.equal(out.stderr.match(/SKIP/g).length, 2);
  assert.match(out.stderr, /gate-verdict: .*"status":"skip"/);
});

test("a tree that names no url asks neither layer, and no default url stands in for one", async () => {
  const r = makeRepo(null, null, { urls: "" });
  const bin = join(r.dir, "probenone.mjs");
  writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(r.dir, "asked.txt"))}, "asked\\n");\nprocess.stdout.write("[]");\n`);
  chmodSync(bin, 0o755);
  const out = await gateAsync(r, { ZANITY_BIN: bin });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(join(r.dir, "asked.txt")), false);
  assert.equal(out.stderr.match(/no url is configured/g).length, 2);
});

test("an answering server with a broken store skips loudly instead of refusing a push", async () => {
  await withServer(async (urls) => {
    const r = makeRepo(REMOVED, [], { urls });
    writeFileSync(join(r.dir, "a.py"), SRC_WITHOUT_UNIT);
    const out = await gateAsync(r, { ZANITY_BIN: fakeZanity(r.dir, { status: 74 }) });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stderr, /SKIP infer: .*could not use its answer store/);
    assert.match(out.stderr, /SKIP semantic: .*could not use its answer store/);
    assert.match(out.stderr, /a model layer never refuses a push/);
    assert.match(out.stderr, /gate-verdict: .*"status":"skip"/);
  });
});

test("a model layer that hangs is killed at the timeout and skips instead of wedging the push", async () => {
  await withServer(async (urls) => {
    const r = makeRepo([ENTRY], [], { urls });
    writeFileSync(join(r.dir, "a.py"), "def g():\n    raise ValueError('x')\n");
    const bin = join(r.dir, "hang.mjs");
    writeFileSync(bin, "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
    chmodSync(bin, 0o755);
    const out = await gateAsync(r, { ZANITY_BIN: bin, ZANITY_TIMEOUT_SECS: "1" });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stderr, /did not finish within 1s and was killed/);
    assert.match(out.stderr, /a model layer never refuses a push/);
    assert.match(out.stderr, /gate-verdict: .*"status":"skip"/);
  });
});

test("an answering server is never asked when no ledger entry was removed", async () => {
  await withServer(async (urls) => {
    const r = makeRepo(null, null, { urls });
    const bin = join(r.dir, "asked.mjs");
    writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(r.dir, "asked.txt"))}, "asked\\n");\nprocess.stdout.write("[]");\n`);
    chmodSync(bin, 0o755);
    const out = await gateAsync(r, { ZANITY_BIN: bin });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(existsSync(join(r.dir, "asked.txt")), false);
    assert.match(out.stderr, /no ledger entry was removed/);
  });
});

test("the model is asked only about the files a removed entry names", async () => {
  await withServer(async (urls) => {
    const r = makeRepo([ENTRY], [], { urls });
    writeFileSync(join(r.dir, "a.py"), "def g():\n    raise ValueError('y')\n");
    writeFileSync(join(r.dir, "untouched.py"), "def h():\n    pass\n");
    const bin = join(r.dir, "argvzanity.mjs");
    writeFileSync(bin, `#!/usr/bin/env node\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(join(r.dir, "argv.txt"))}, process.argv.slice(2).join(" ") + "\\n");\nprocess.stdout.write("[]");\n`);
    chmodSync(bin, 0o755);
    const out = await gateAsync(r, { ZANITY_BIN: bin });
    assert.equal(out.status, 0, out.stderr);
    const asked = readFileSync(join(r.dir, "argv.txt"), "utf8").trim().split("\n");
    assert.ok(asked.every((a) => !a.includes("untouched.py")), `untouched file was asked about: ${asked.join(" | ")}`);
    assert.ok(asked.every((a) => !a.split(" ").includes(".")), `the whole tree was asked about: ${asked.join(" | ")}`);
  });
});

test("an errored model layer still refuses a removal it could not verify", async () => {
  await withServer(async (urls) => {
    const r = makeRepo([ENTRY], [], { urls });
    writeFileSync(join(r.dir, "a.py"), "def f():\n    raise ValueError('y')\n");
    const out = await gateAsync(r, { ZANITY_BIN: fakeZanity(r.dir, { status: 74 }) });
    assert.equal(out.status, 1);
    assert.match(out.stderr, /no model server answered to verify the fix/);
    assert.match(out.stderr, /SKIP infer:/);
  });
});

test("an unset ZANITY_STORE defaults to a writable path under the repo tmp", async () => {
  await withServer(async (urls) => {
    const r = makeRepo(REMOVED, [], { urls });
    writeFileSync(join(r.dir, "a.py"), SRC_WITHOUT_UNIT);
    const seen = join(r.dir, "seen.txt");
    const bin = join(r.dir, "storeprobe.mjs");
    writeFileSync(bin, `#!/usr/bin/env node\nimport { writeFileSync, existsSync } from "node:fs";\nimport { dirname } from "node:path";\nconst s = process.env.ZANITY_STORE;\nwriteFileSync(${JSON.stringify(seen)}, s + "\\n" + existsSync(dirname(s)));\nprocess.stdout.write("[]");\n`);
    chmodSync(bin, 0o755);
    const env = { ZANITY_BIN: bin };
    const out = await gateAsync(r, { ...env, ZANITY_STORE: "" });
    assert.equal(out.status, 0);
    const [store, exists] = readFileSync(seen, "utf8").split("\n");
    assert.ok(store.startsWith(join(realpathSync(r.dir), "tmp")), store);
    assert.equal(exists, "true");
  });
});

test("an explicit ZANITY_STORE is kept", async () => {
  await withServer(async (urls) => {
    const r = makeRepo(REMOVED, [], { urls });
    writeFileSync(join(r.dir, "a.py"), SRC_WITHOUT_UNIT);
    const seen = join(r.dir, "seen.txt");
    const bin = join(r.dir, "storeprobe.mjs");
    writeFileSync(bin, `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(seen)}, process.env.ZANITY_STORE);\nprocess.stdout.write("[]");\n`);
    chmodSync(bin, 0o755);
    const out = await gateAsync(r, { ZANITY_BIN: bin, ZANITY_STORE: "/tmp/mine.db" });
    assert.equal(out.status, 0);
    assert.equal(readFileSync(seen, "utf8"), "/tmp/mine.db");
  });
});

test("a removal is refused when the function was only edited and the server is down", () => {
  const r = makeRepo([ENTRY], [], { urls: deadUrls });
  writeFileSync(join(r.dir, "a.py"), "def f():\n    raise ValueError('y')\n");
  const out = gate(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /no model server answered/);
});

test("a removal is accepted when the function is gone", () => {
  const r = makeRepo([ENTRY], [], { urls: deadUrls });
  writeFileSync(join(r.dir, "a.py"), "def g():\n    return 1\n");
  assert.equal(gate(r).status, 0);
});

test("a removal is refused when the unit is still in the file as a default export", () => {
  const r = makeRepo([ENTRY], [], { urls: deadUrls });
  writeFileSync(join(r.dir, "a.py"), "export default function f() {\n  return 1;\n}\n");
  const out = gate(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /vague-error at a\.py in f/);
});

test("a removal is refused when the unit is still in the file in a form the locator cannot parse", () => {
  const r = makeRepo([ENTRY], [], { urls: deadUrls });
  writeFileSync(join(r.dir, "a.py"), "f = make(\n  1)\n");
  const out = gate(r);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /could not be located/);
});

test("a removal is accepted when a default-export unit is gone", () => {
  const r = makeRepo([ENTRY], [], { urls: deadUrls });
  writeFileSync(join(r.dir, "a.py"), "export default function g() {\n  return 1;\n}\n");
  assert.equal(gate(r).status, 0);
});

test("a removal is accepted when the server is up and the rule no longer fires", async () => {
  await withServer(async (urls) => {
    const r = makeRepo([ENTRY], [], { urls });
    const out = await gateAsync(r, { ZANITY_BIN: fakeZanity(r.dir, { findings: [] }) });
    assert.equal(out.status, 0, out.stderr);
  });
});

test("a removal is refused when the server is up and the rule still fires", async () => {
  await withServer(async (urls) => {
    const r = makeRepo([ENTRY], [], { urls });
    const findings = [{ rule: "vague-error", path: "a.py", line: 2 }];
    const out = await gateAsync(r, { ZANITY_BIN: fakeZanity(r.dir, { findings }) });
    assert.equal(out.status, 1);
    assert.match(out.stderr, /still fires/);
  });
});

const JS_ENTRY = { ...ENTRY, path: "a.js" };
const FLOW = [
  ["if", "function f() {\n  if (x) {\n    bad();\n  }\n}\n", 3],
  ["for", "function f() {\n  for (;;) {\n    bad();\n    break;\n  }\n}\n", 3],
  ["while", "function f() {\n  while (x) {\n    bad();\n  }\n}\n", 3],
  ["switch", "function f() {\n  switch (x) {\n    case 1:\n      bad();\n  }\n}\n", 4],
  ["catch", "function f() {\n  try {\n    ok();\n  }\n  catch (e) {\n    bad();\n  }\n}\n", 6],
];

const removalVerdict = (entry, src, fire) => withServer((urls) => {
  const r = makeRepo([entry], [], { urls, files: { [entry.path]: src } });
  return gateAsync(r, { ZANITY_BIN: fakeZanity(r.dir, { findings: [{ rule: entry.rule, path: entry.path, line: fire }] }) });
});

test("a removal is refused when the rule fires below a control-flow line in the edited function", async () => {
  for (const [kw, src, fire] of FLOW) {
    const out = await removalVerdict(JS_ENTRY, src, fire);
    assert.equal(out.status, 1, `${kw}: the removal was let through`);
    assert.match(out.stderr, /vague-error at a\.js in f still fires/, kw);
  }
});

test("a sibling method still ends the span while a firing line inside the edited method refuses", async () => {
  const src = "class A {\n  f(x) {\n    if (x) {\n      bad();\n    }\n  }\n  g(y) {\n    bad();\n  }\n}\n";
  assert.equal((await removalVerdict(JS_ENTRY, src, 4)).status, 1);
  assert.equal((await removalVerdict(JS_ENTRY, src, 8)).status, 0);
});

test("a following top-level declaration ends the edited function's span", async () => {
  const src = "function f() {\n  if (x) {\n    bad();\n  }\n}\nfunction g() {\n  bad();\n}\n";
  assert.equal((await removalVerdict(JS_ENTRY, src, 7)).status, 0);
});

test("a Python control-flow line does not end the edited function's span", async () => {
  const out = await removalVerdict(ENTRY, "def f():\n    if x:\n        raise ValueError('x')\n", 3);
  assert.equal(out.status, 1, out.stderr);
  assert.match(out.stderr, /still fires/);
});

test("the export keeps confirmed labels only and is byte-identical on a rerun", () => {
  const dir = mkdtempSync(join(tmpdir(), "zexport-"));
  const store = join(dir, "z.db");
  const db = new DatabaseSync(store);
  db.exec("CREATE TABLE observations (path TEXT, rule TEXT, unit_hash TEXT, unit_name TEXT, line INTEGER);CREATE TABLE labels (rule TEXT, unit_hash TEXT, real INTEGER, labelled_at TEXT);");
  db.exec("INSERT INTO observations VALUES ('b.py','r','h2','g',1),('a.py','r','h1','f',1),('c.py','r','h3','k',1);");
  db.exec("INSERT INTO labels VALUES ('r','h2',1,'t2'),('r','h1',1,'t1'),('r','h3',0,'t3');");
  db.close();
  const exp = () => spawnSync("node", [EXPORT], { encoding: "utf8", env: { ...process.env, ZANITY_STORE: store } });
  const a = exp();
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(JSON.parse(a.stdout).map((e) => e.unit_name), ["f", "g"]);
  assert.equal(exp().stdout, a.stdout);
});
