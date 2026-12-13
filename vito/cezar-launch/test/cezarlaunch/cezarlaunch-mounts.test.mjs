import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataMounts, reposDir, reposMounts, scratchDir, scratchMounts, scratchPresent, skillsMounts } from "../../src/cezarlaunch/cezarlaunch-mounts.mjs";
import { createArgs } from "../../src/cezarlaunch/cezarlaunch-args.mjs";
import { DATA_TARGET, SCRATCH_TARGET } from "../../src/cezarlaunch/cezarlaunch-shared.mjs";

const FORBIDDEN = [".colima", "Library/Keychains", ".sandcastle-secrets", "/ca-key", "/proxy-log"];

test("the data volume is the only -v source Cezar owns, and names nothing wider", () => {
  assert.deepEqual(dataMounts({ home: "/Users/m" }), [`/Users/m/.cezar/cockpit:${DATA_TARGET}:rw`]);
});

test("the rendered -v list is exactly the CA and the data volume", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: { HTTPS_PROXY: "http://vitoproxy:3128" },
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }), 
  });
  const vs = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.deepEqual(vs, ["/tmp/ca:/ca:ro", `/Users/m/.cezar/cockpit:${DATA_TARGET}:rw`]);
  for (const v of vs) for (const f of FORBIDDEN) assert.ok(!v.includes(f), `${v} names ${f}`);
});

test("a data volume that overlaps a forbidden root is refused", () => {
  assert.throws(() => dataMounts({ home: "/Users/m", forbidden: ["/Users/m/.cezar/cockpit/sub"] }), /overlaps/);
  assert.throws(() => dataMounts({ home: "/Users/m", forbidden: ["/Users/m"] }), /overlaps/);
});

test("pi's agent directory is named explicitly on the data mount, never derived from HOME", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: {},
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }),
  });
  assert.ok(args.includes("PI_CODING_AGENT_DIR=/state/pi-agent"));
  assert.ok(args.includes("CEZ_PI_EXTRA_TOOLS=ask_advisor,record_advisor_outcome,subagent,codemode"));
  assert.ok(args.includes("CEZ_PI_PROJECT_EXTENSIONS=1"));
  assert.ok(!args.some((a) => a.startsWith("/home/")));
});

test("the agent's clone is the cockpit's writable workdir, at the path repo setup used", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: {},
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }), cloneDir: "/Users/m/cezar-work/r/clone", cloneTarget: "/work/r",
  });
  assert.ok(args.includes("/Users/m/cezar-work/r/clone:/work/r:rw"));
  assert.equal(args[args.indexOf("-w") + 1], "/work/r");
  assert.ok(args.includes("VITO_WORK_DIR=/work/r"));
});

test("gh's config directory is named explicitly on the data mount, never derived from HOME", () => {
  const args = createArgs({
    name: "n", tag: "t", network: "net", proxyEnv: {},
    caMount: "/tmp/ca:/ca:ro", dataMounts: dataMounts({ home: "/Users/m" }),
  });
  assert.ok(args.includes("GH_CONFIG_DIR=/state/gh"));
});

test("the host's ~/.agents/skills is mounted read-only at the cockpit user's home, live", () => {
  const m = skillsMounts({ home: "/Users/m", isDir: () => true, real: (p) => p });
  assert.deepEqual(m, ["/Users/m/.agents/skills:/home/cezar/.agents/skills:ro"]);
  const args = createArgs({ name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/tmp/ca:/ca:ro", dataMounts: [...dataMounts({ home: "/Users/m" }), ...m] });
  const vs = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
  assert.deepEqual(vs, ["/tmp/ca:/ca:ro", `/Users/m/.cezar/cockpit:${DATA_TARGET}:rw`, ...m]);
});

test("no host skills directory means no skills mount, and one overlapping a forbidden root is refused", () => {
  assert.deepEqual(skillsMounts({ home: "/Users/m", isDir: () => false }), []);
  assert.throws(() => skillsMounts({ home: "/Users/m", isDir: () => true, real: (p) => p, forbidden: ["/Users/m/.agents"] }), /overlaps/);
  assert.throws(() => skillsMounts({ home: "/Users/m", isDir: () => true, real: (p) => (p.endsWith(".agents/skills") ? "/Users/m/.cezar/secrets" : p) }), /overlaps/);
});

test("the cockpit's /tmp is a 1g tmpfs", () => {
  const args = createArgs({ name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/tmp/ca:/ca:ro", dataMounts: [] });
  assert.equal(args[args.indexOf("--tmpfs") + 1], "/tmp:mode=1777,size=1g");
});

test("scratch is a tmpfs over /state/tmp, off virtiofs", () => {
  const args = createArgs({ name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/tmp/ca:/ca:ro", dataMounts: [] });
  assert.ok(args.includes("/state/tmp:exec,mode=0700,uid=10001,size=24g"));
});

test("the repos volume is ~/.cezar/repos at /repos, rw, created on demand", () => {
  const made = [];
  assert.deepEqual(reposMounts({ home: "/Users/m", fs: { mkdirSync: (p) => made.push(p) } }), ["/Users/m/.cezar/repos:/repos:rw"]);
  assert.deepEqual(made, ["/Users/m/.cezar/repos"]);
});

test("a repos volume that overlaps secrets, the cockpit, a forbidden root or its own subfolder is refused before any directory is made", () => {
  const fs = { mkdirSync: () => assert.fail("must not create") };
  for (const forbidden of [["/Users/m/.cezar"], ["/Users/m/.cezar/repos/sub"], ["/Users/m"], ["/Users/m/.cezar/repos/scratch"]]) {
    assert.throws(() => reposMounts({ home: "/Users/m", forbidden, fs }), /overlaps/);
  }
});

test("a repos or scratch volume that is a symlink into another owned folder is refused through the link", () => {
  hosted((home) => {
    mkdirSync(join(home, ".cezar", "cockpit"), { recursive: true });
    symlinkSync(join(home, ".cezar", "cockpit"), reposDir(home));
    assert.throws(() => reposMounts({ home, fs: { mkdirSync() {} } }), /overlaps/);
    rmSync(reposDir(home));
    mkdirSync(join(home, ".cezar", "repos"), { recursive: true });
    symlinkSync(join(home, ".cezar", "repos"), scratchDir(home));
    assert.throws(() => scratchMounts({ home }), /overlaps/);
  });
});

const hosted = (fn) => {
  const home = mkdtempSync(join(tmpdir(), "cez-mounts-"));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
};

test("the scratch volume is ~/.cezar/scratch at /scratch, rw, and only when the host folder exists", () => {
  hosted((home) => {
    assert.equal(scratchPresent({ home }), false);
    assert.deepEqual(scratchMounts({ home }), []);
    mkdirSync(scratchDir(home), { recursive: true });
    assert.equal(scratchPresent({ home }), true);
    assert.deepEqual(scratchMounts({ home }), [`${scratchDir(home)}:${SCRATCH_TARGET}:rw`]);
    const args = createArgs({ name: "n", tag: "t", network: "net", proxyEnv: {}, caMount: "/tmp/ca:/ca:ro", dataMounts: [...dataMounts({ home }), ...scratchMounts({ home })] });
    const vs = args.flatMap((a, i) => (args[i - 1] === "-v" ? [a] : []));
    assert.deepEqual(vs, ["/tmp/ca:/ca:ro", `${join(home, ".cezar", "cockpit")}:${DATA_TARGET}:rw`, `${scratchDir(home)}:${SCRATCH_TARGET}:rw`]);
  });
});

test("a scratch folder that overlaps the cockpit, the repos dir, secrets or a forbidden root is refused", () => {
  hosted((home) => {
    mkdirSync(scratchDir(home), { recursive: true });
    for (const forbidden of [[join(home, ".cezar")], [`${scratchDir(home)}/sub`], [home]]) {
      assert.throws(() => scratchMounts({ home, forbidden }), /overlaps/, `refuses ${forbidden[0]}`);
    }
  });
});

test("a scratch folder that is a symlink into secrets is refused through the link, not by its own path", () => {
  hosted((home) => {
    mkdirSync(join(home, ".cezar", "secrets"), { recursive: true });
    symlinkSync(join(home, ".cezar", "secrets"), scratchDir(home));
    assert.equal(scratchPresent({ home }), true);
    assert.throws(() => scratchMounts({ home }), /overlaps/);
  });
});
