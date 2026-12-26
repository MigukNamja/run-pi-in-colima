import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "shipmanifest.sh");

const SRCROOT = mkdtempSync(join(tmpdir(), "shipmanifest-consumer-src-"));
mkdirSync(join(SRCROOT, "bin"));
const SRCBIN = join(SRCROOT, "bin");
after(() => rmSync(SRCROOT, { recursive: true, force: true }));

const run = (cwd, script, env = {}) => spawnSync("bash", ["-c", `info() { echo "info: $*"; }; die() { echo "die: $*" >&2; exit 9; }; source "${MODULE}"; ${script}`], { cwd, encoding: "utf8", env: { ...process.env, ...env } });

const fixture = (fn) => {
  const root = mkdtempSync(join(tmpdir(), "shipmanifest-"));
  try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

const touch = (root, rel) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), "x\n");
};

test("entry listers print one path per line", () => {
  fixture((root) => {
    const lines = (fn) => run(root, fn).stdout.trim().split("\n");
    assert.ok(lines("shipmanifest_entries").includes("bin/afk.sh"));
    assert.ok(lines("shipmanifest_afk_entries").includes("afklock.mjs"));
    assert.ok(lines("shipmanifest_rendered_entries").includes("tui.mts"));
    const service = lines("shipmanifest_service_entries");
    assert.ok(service.includes("afklock.mjs") && service.includes("tui.mts"));
    assert.deepEqual(lines("shipmanifest_host_only_folders"), ["comment-gate", "scanners"]);
  });
});

test("service_source maps module families to their service", () => {
  fixture((root) => {
    const src = (m) => run(root, `shipmanifest_service_source ${m}`).stdout.split("\n")[0];
    assert.equal(src("forwards.mjs"), "credential-proxy");
    assert.equal(src("afkq/afkq-loop.mjs"), "afk-run");
    assert.equal(src("herdr/herdr-ladder.mjs"), "herdr");
    assert.equal(src("tui-setup.mts"), "tui-run");
    assert.equal(src("vmguard-docker.mjs"), "vmguard");
    assert.equal(src("main.mts"), ".sandcastle");
    assert.equal(run(root, "shipmanifest_afk_source forwards.mjs").stdout, "credential-proxy\n");
  });
});

test("#2286: a name with no owner row fails loudly instead of silently defaulting to .sandcastle", () => {
  fixture((root) => {
    const r = run(root, "shipmanifest_service_source brandnew.mjs");
    assert.notEqual(r.status, 0, "an unmanifested name must not answer a silent default — the fallthrough routed every future addition to .sandcastle by accident");
    assert.match(r.stderr, /ERROR:/);
    assert.match(r.stderr, /brandnew\.mjs/);
    const viaAf = run(root, "shipmanifest_afk_source brandnew.mjs");
    assert.notEqual(viaAf.status, 0, "the afk seam answers the same loud refusal");
    assert.match(viaAf.stderr, /ERROR:/);
  });
});

test("topology and required decide by source-versus-consumer tree", () => {
  fixture((root) => {
    mkdirSync(join(root, "bin"));
    const same = run(root, 'shipmanifest_topology "$PWD" "$PWD/bin"; echo; shipmanifest_required "$PWD" required "$PWD/bin"; echo "rc=$?"; shipmanifest_required "$PWD" forbidden "$PWD/bin"');
    assert.match(same.stdout, /^source tree\nrc=0\nbin\/lib\/image\/pimirrorlib\/stampvalues\.sh$/m);
    const other = mkdtempSync(join(tmpdir(), "shipmanifest-src-"));
    try {
      mkdirSync(join(other, "bin"));
      const consumer = run(root, `shipmanifest_topology "$PWD" "${other}/bin"; echo; shipmanifest_required "$PWD" required "${other}/bin"; shipmanifest_required "$PWD" bogus "${other}/bin"; echo "rc=$?"`);
      assert.match(consumer.stdout, /^consumer\nbin\/lib\/image\/pimirrorlib\/stampvalues\.sh\nrc=1\n$/);
    } finally { rmSync(other, { recursive: true, force: true }); }
    const unresolved = run(root, 'shipmanifest_topology "$PWD" ""; shipmanifest_same_tree "" "$PWD"; echo " rc=$?"');
    assert.match(unresolved.stdout, /^unresolved rc=2\n$/);
    assert.match(unresolved.stderr, /topology undecidable/);
    assert.match(run(root, 'shipmanifest_same_tree "/nonexistent-a" "$PWD"').stderr, /source root/);
    assert.match(run(root, 'shipmanifest_same_tree "$PWD/bin" "/nonexistent-b"').stderr, /target root/);
  });
});

test("remove deletes shipped files, keeps others and prunes empty dirs", () => {
  fixture((root) => {
    ["bin/afk.sh", "bin/lib/platform.sh", "bin/lib/envchecklib/die.sh", "bin/lib/image/pimirrorlib/stampvalues.sh"].forEach((f) => touch(root, f));
    touch(root, "bin/init-repo.sh");
    touch(root, "bin/lib/keepme.sh");
    const r = run(root, "shipmanifest_remove", { SCRIPT_DIR: SRCBIN });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /removed bin\/afk\.sh \(launcher — bin\/init-repo\.sh itself is kept\)/);
    assert.match(r.stdout, /removed bin\/lib\/platform\.sh \(launcher helper shipped by the installer\)/);
    assert.ok(!existsSync(join(root, "bin/lib/platform.sh")));
    assert.ok(!existsSync(join(root, "bin/lib/envchecklib")));
    assert.ok(!existsSync(join(root, "bin/lib/image/pimirrorlib")));
    assert.ok(existsSync(join(root, "bin/init-repo.sh")));
    assert.ok(existsSync(join(root, "bin/lib/keepme.sh")));
  });
});

test("remove on an empty tree succeeds and prunes an empty bin/lib", () => {
  fixture((root) => {
    mkdirSync(join(root, "bin/lib"), { recursive: true });
    const r = run(root, "shipmanifest_remove_entry bin/afk.sh; echo rc=$?; shipmanifest_remove", { SCRIPT_DIR: SRCBIN });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /rc=1/);
    assert.ok(!existsSync(join(root, "bin/lib")));
  });
});

test("remove fails when topology is undecidable", () => {
  fixture((root) => {
    const r = run(root, "shipmanifest_remove", { SCRIPT_DIR: "" });
    assert.notEqual(r.status, 0);
  });
});

test("present is true when any shipped file exists", () => {
  fixture((root) => {
    const env = { SCRIPT_DIR: SRCBIN };
    assert.notEqual(run(root, "shipmanifest_present", env).status, 0);
    touch(root, "bin/lib/tsname.sh");
    assert.equal(run(root, "shipmanifest_present", env).status, 0);
    assert.notEqual(run(root, "shipmanifest_present", { SCRIPT_DIR: "" }).status, 0);
  });
});

test("ship copies lib entries from the source dir and verify reports gaps", () => {
  fixture((root) => {
    const src = join(root, "src");
    const dst = join(root, "dst");
    mkdirSync(dst);
    const entries = run(root, "shipmanifest_entries").stdout.trim().split("\n").filter((f) => f.startsWith("bin/lib/"));
    entries.forEach((f) => touch(src, f.replace(/^bin\//, "")));
    const h = "a".repeat(64);
    writeFileSync(join(src, "lib/image/pimirror.sh"), `pimirror_stamp_values_print() { printf 'PIMIRROR_TPL_SHA_DOCKERFILE="${h}"\\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="${h}"\\n'; }\n`);
    const r = run(dst, `shipmanifest_ship "${src}"`, { SCRIPT_DIR: src });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(existsSync(join(dst, "bin/lib/platform.sh")));
    assert.ok(existsSync(join(dst, "bin/lib/afkreportlib/staged.sh")));
    assert.ok(!existsSync(join(dst, "bin/afk.sh")));
    assert.match(readFileSync(join(dst, "bin/lib/image/pimirrorlib/stampvalues.sh"), "utf8"), /^PIMIRROR_TPL_SHA_DOCKERFILE="a{64}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="a{64}"\n$/);
    const v = run(dst, "shipmanifest_verify", { SCRIPT_DIR: src });
    assert.equal(v.status, 9);
    assert.match(v.stderr, /provisioning incomplete: bin\/afk\.sh missing/);
  });
});

test("drop_forbidden refuses a tracked generated file", () => {
  fixture((root) => {
    touch(root, "gen.sh");
    spawnSync("git", ["init", "-q"], { cwd: root });
    spawnSync("git", ["add", "gen.sh"], { cwd: root });
    const tracked = run(root, "shipmanifest_drop_forbidden gen.sh");
    assert.equal(tracked.status, 1);
    assert.match(tracked.stderr, /is tracked in the source tree/);
    spawnSync("git", ["rm", "-q", "--cached", "gen.sh"], { cwd: root });
    const dropped = run(root, "shipmanifest_drop_forbidden gen.sh");
    assert.match(dropped.stdout, /removed stale gen\.sh/);
    assert.ok(!existsSync(join(root, "gen.sh")));
  });
});
