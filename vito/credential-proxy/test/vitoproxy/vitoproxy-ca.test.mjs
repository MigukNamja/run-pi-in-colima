import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateRunCa, removeRunCa, withRunCa, RUN_CA_DAYS, LEAF_DAYS } from "../../src/vitoproxy/vitoproxy-ca.mjs";
import { sandboxEnv, startProxy } from "../../src/vitoproxy/vitoproxy-lifecycle.mjs";
import { parseGrants } from "../../src/vitoproxy/vitoproxy-policy.mjs";

const grants = parseGrants([
  { name: "A", value: "v1", hosts: ["api.one.test"], header: "x-a" },
  { name: "B", value: "v2", hosts: ["api.two.test", "api.one.test"], header: "x-b" },
]);

let serial = 0;
function fakeOpenssl(seen = []) {
  return (args) => {
    if (args[0] === "x509") return "X509v3 Name Constraints: critical";
    const at = (flag) => args[args.indexOf(flag) + 1];
    seen.push({ args, config: readFileSync(at("-config"), "utf8") });
    serial += 1;
    writeFileSync(at("-keyout"), `PRIVATE-KEY-${serial}`);
    writeFileSync(at("-out"), `CERT-${serial}`);
  };
}

const scratch = () => mkdtempSync(join(tmpdir(), "vitoca-test-"));
const mode = (p) => statSync(p).mode & 0o777;

test("the CA lives in a 0700 directory with the key private and only the cert in the sandbox directory", () => {
  const base = scratch();
  const ca = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() });
  assert.equal(mode(ca.root), 0o700);
  assert.equal(mode(ca.proxyDir), 0o700);
  assert.equal(mode(join(ca.proxyDir, "ca.key")), 0o600);
  assert.deepEqual(readdirSync(ca.proxyDir).sort(), ["ca.crt", "ca.key"]);
  assert.deepEqual(readdirSync(ca.sandboxDir), ["ca.crt"]);
  assert.match(readFileSync(join(ca.sandboxDir, "ca.crt"), "utf8"), /^CERT-/);
  removeRunCa(ca);
  rmSync(base, { recursive: true });
});

test("a directory inside a forbidden root is refused before anything is written", () => {
  const base = scratch();
  assert.throws(() => generateRunCa({ runId: "r1", grants, baseDir: join(base, "x"), forbiddenRoots: [base], openssl: fakeOpenssl() }), /inside/);
  assert.deepEqual(readdirSync(base), []);
  rmSync(base, { recursive: true });
});

test("a symlinked base directory that lands inside a forbidden root is refused before anything is written", () => {
  const base = scratch();
  const forbidden = scratch();
  const link = join(base, "link");
  symlinkSync(forbidden, link);
  assert.throws(() => generateRunCa({ runId: "r1", grants, baseDir: link, forbiddenRoots: [forbidden], openssl: fakeOpenssl() }), /inside/);
  assert.deepEqual(readdirSync(forbidden), [], "the CA must not be written inside the forbidden root the symlink reaches");
  rmSync(base, { recursive: true });
  rmSync(forbidden, { recursive: true });
});

test("name constraints permit exactly the granted hosts and exclude every IP", () => {
  const base = scratch();
  const seen = [];
  const ca = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl(seen) });
  const line = seen[0].config.split("\n").find((l) => l.startsWith("nameConstraints"));
  assert.deepEqual(line.match(/permitted;DNS:[^,]+/g), ["permitted;DNS:api.one.test", "permitted;DNS:api.two.test"]);
  assert.match(line, /^nameConstraints = critical,/);
  assert.match(line, /excluded;IP:0\.0\.0\.0\/0\.0\.0\.0/);
  assert.match(seen[0].config, /CA:true, pathlen:0/);
  assert.ok(!existsSync(join(ca.root, "ca.cnf")));
  removeRunCa(ca);
  rmSync(base, { recursive: true });
});

test("the CA is minted for its default life, strictly longer than the leaf life it signs", () => {
  const base = scratch();
  const seen = [];
  const ca = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl(seen) });
  const args = seen[0].args;
  assert.equal(args[args.indexOf("-days") + 1], String(RUN_CA_DAYS));
  assert.ok(RUN_CA_DAYS > LEAF_DAYS, "a leaf re-minted under a CA that expires with it is still dead at the CA's mark");
  removeRunCa(ca);
  rmSync(base, { recursive: true });
});

test("a host that could inject config text is refused", () => {
  const evil = { hosts: ["a.test\nbasicConstraints = CA:false"] };
  assert.throws(() => generateRunCa({ runId: "r", grants: [evil], openssl: fakeOpenssl() }), /name constraint/);
  assert.throws(() => generateRunCa({ runId: "r", grants: [], openssl: fakeOpenssl() }), /no granted hosts/);
});

test("two runs never share a CA", () => {
  const base = scratch();
  const a = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() });
  const b = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() });
  assert.notEqual(a.root, b.root);
  assert.notEqual(readFileSync(join(a.proxyDir, "ca.key"), "utf8"), readFileSync(join(b.proxyDir, "ca.key"), "utf8"));
  removeRunCa(a);
  removeRunCa(b);
  rmSync(base, { recursive: true });
});

test("teardown removes the CA, on success and on failure", async () => {
  const base = scratch();
  let root;
  withRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() }, (ca) => { root = ca.root; });
  assert.ok(!existsSync(root));
  assert.throws(() => withRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() }, (ca) => { root = ca.root; throw new Error("boom"); }), /boom/);
  assert.ok(!existsSync(root));
  await withRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() }, async (ca) => { root = ca.root; });
  assert.ok(!existsSync(root));
  assert.throws(() => generateRunCa({ runId: "r1", grants, baseDir: base, openssl: () => {} }), /no key and cert/);
  assert.deepEqual(readdirSync(base), []);
  rmSync(base, { recursive: true });
});

test("the key never appears in sandbox-facing args, env or mounts", () => {
  const base = scratch();
  const ca = generateRunCa({ runId: "r1", grants, baseDir: base, openssl: fakeOpenssl() });
  const key = readFileSync(join(ca.proxyDir, "ca.key"), "utf8");
  const calls = [];
  startProxy({ docker: (args, o) => { calls.push({ args, input: o?.input }); return ""; }, runId: "r1", image: "i", command: ["x"], caDir: ca.proxyDir, logDir: "/tmp/l", grants });
  const run = calls.find((c) => c.args[0] === "run").args;
  assert.ok(run.includes(`${ca.proxyDir}:/ca:ro`));
  assert.ok(!JSON.stringify(calls).includes(key));
  assert.ok(!JSON.stringify(sandboxEnv()).includes(key));
  assert.ok(!JSON.stringify(sandboxEnv()).includes(ca.proxyDir));
  assert.equal(sandboxEnv().NODE_EXTRA_CA_CERTS, "/ca/ca.crt");
  for (const f of readdirSync(ca.sandboxDir)) assert.ok(!readFileSync(join(ca.sandboxDir, f), "utf8").includes(key));
  removeRunCa(ca);
  rmSync(base, { recursive: true });
});
