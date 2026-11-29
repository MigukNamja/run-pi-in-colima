import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "launcherlib.sh");

const bashProbe = (script, opts = {}) =>
  spawnSync("bash", ["-c", script], { cwd: opts.cwd ?? ROOT, encoding: "utf8", env: opts.env ?? process.env });

const stubDocker = (dir) => {
  const d = join(dir, "stubbin");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "docker"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(d, "docker"), 0o755);
  return { ...process.env, PATH: `${d}:${process.env.PATH}` };
};

const copyModules = (dir) => {
  const libdir = join(dir, "bin", "lib");
  mkdirSync(join(libdir, "image"), { recursive: true });
  for (const m of ["launcherlib", "envcheck", "nodedeps", "tsname", "repowisepin", "image/imagebuild", "image/pimirror"]) {
    copyFileSync(resolve(ROOT, "bin", "lib", `${m}.sh`), join(libdir, `${m}.sh`));
  }
  for (const lib of ["envchecklib", "image/pimirrorlib", "image/imagebuildlib"]) cpTree(resolve(ROOT, "bin", "lib", lib), join(libdir, lib), { recursive: true });
  writeStampValues(join(libdir, "image/pimirrorlib"));
};

test("launcher_die: exit 1, ERROR-prefixed line on stderr", () => {
  const r = bashProbe('source bin/lib/launcherlib.sh; launcher_die "boom happened"');
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), "ERROR: boom happened");
  assert.equal(r.stdout, "");
});

test("launcher_parse_args: flags, values, sep and fallthrough across the two launcher specs", () => {
  const probe = (spec, args) => {
    const r = bashProbe(
      `source bin/lib/launcherlib.sh
launcher_parse_args ${JSON.stringify(spec)} ${args}
printf 'R=%s A=%s G=%s N=<%s> ARGS=<%s>\\n' "$REBUILD" "$ATTACH" "$NAME_GIVEN" "$NAME_RAW" "${"$"}{ARGS[*]}"`,
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  assert.equal(probe("attach sep", "--rebuild --attach --name work -c"), "R=1 A=1 G=1 N=<work> ARGS=<-c>");
  assert.equal(probe("attach sep", "--name=orch --rebuild"), "R=1 A=0 G=1 N=<orch> ARGS=<>");
  assert.equal(probe("attach sep", "-c --attach -- -a"), "R=0 A=1 G=0 N=<> ARGS=<-c -a>");
  assert.equal(probe("help", "--rebuild -c"), "R=1 A=0 G=0 N=<> ARGS=<-c>");
  assert.equal(probe("help", "--"), "R=0 A=0 G=0 N=<> ARGS=<-->");
  assert.equal(probe("attach sep", "--attach -h"), "R=0 A=1 G=0 N=<> ARGS=<-h>");
  const helpOut = bashProbe("bash bin/afk.sh -h");
  assert.equal(helpOut.status, 0, helpOut.stderr);
  assert.ok(helpOut.stdout.includes("--rebuild") && helpOut.stdout.includes("--name"), "afk -h prints the launcher's own header (usage arm reads $0)");
  assert.equal(probe("attach sep", "--attach -h"), "R=0 A=1 G=0 N=<> ARGS=<-h>");
  assert.equal(probe("attach sep", "--rebuild --rebuild"), "R=1 A=0 G=0 N=<> ARGS=<>");
});

test("launcher_parse_args: --name value contract (missing value, flag-looking value)", () => {
  const refuse = (spec, args) => {
    const r = bashProbe(`source bin/lib/launcherlib.sh; launcher_parse_args ${JSON.stringify(spec)} ${args}`);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /--name requires a value — pass the label as the next argument \(e\.g\. --name work\) or use --name=<label>\./);
  };
  refuse("attach sep", "--name");
  refuse("attach sep", "--name --attach");
  refuse("help", "--name --rebuild");
});

test("launcher_parse_args: unknown SPEC token refuses launcher-side (authoring bug, never user-facing)", () => {
  const r = bashProbe('source bin/lib/launcherlib.sh; launcher_parse_args "attach bogus" -c');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown SPEC token 'bogus' — fix the launcher \(bin\/lib\/launcherlib\.sh knows attach, sep, help, probe, model\)\./);
});

test("launcher_parse_args: the probe arm is spec-gated — PROBE only with the probe token, else the flag rides as a positional (#355)", () => {
  const on = bashProbe(`source bin/lib/launcherlib.sh
launcher_parse_args "help probe" --preflight
printf 'P=%s ARGS=<%s>\\n' "$PROBE" "${"$"}{ARGS[*]}"`);
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /P=1 ARGS=<>$/m);
  const off = bashProbe(`source bin/lib/launcherlib.sh
launcher_parse_args "help" --preflight
printf 'P=%s ARGS=<%s>\\n' "$PROBE" "${"$"}{ARGS[*]}"`);
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /P=0 ARGS=<--preflight>/);
});

test("launcher_stage_name: join/inert echoes, export, conflict/empty/mode refusals", () => {
  const withName = (mode, args, script = "") =>
    bashProbe(
      `source bin/lib/launcherlib.sh
${script}
launcher_parse_args "attach sep" ${args}
launcher_stage_name ${mode}
printf 'exported=<%s>\\n' "${"$"}{TUI_NAME-}"`,
    );
  const join = withName("join", "--name work");
  assert.equal(join.status, 0, join.stderr);
  assert.ok(join.stdout.includes("==> Tailnet name label: work (node joins as pi-tui-work-<container id>)"), join.stdout);
  assert.ok(join.stdout.includes("exported=<work>"), join.stdout);
  const inert = withName("inert", "--name=orch");
  assert.ok(inert.stdout.includes("==> Tailnet name label: orch (inert: the AFK image ships no tailscale binaries)"), inert.stdout);

  const conflict = bashProbe('source bin/lib/launcherlib.sh; launcher_parse_args "attach sep" --name work --attach; launcher_stage_name join');
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /--name cannot combine with --attach — the tailnet name is minted at container creation\./);

  const empty = bashProbe('source bin/lib/launcherlib.sh; launcher_parse_args "attach sep" --name "!!!"; launcher_stage_name join');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /sanitizes to an empty tailnet label — pass 1-4 letters\/digits \(separators map to hyphens\), e\.g\. work or orch\./);

  const badMode = bashProbe('source bin/lib/launcherlib.sh; launcher_parse_args "attach sep" --name work; launcher_stage_name sideways');
  assert.equal(badMode.status, 1);
  assert.match(badMode.stderr, /unknown label mode 'sideways' — fix the launcher \(bin\/lib\/launcherlib\.sh knows join, inert\)\./);

  const noName = bashProbe('source bin/lib/launcherlib.sh; launcher_parse_args "attach sep"; launcher_stage_name join');
  assert.equal(noName.status, 0, noName.stderr);
  assert.ok(!noName.stdout.includes("Tailnet name label"), "no --name → no staging");
});

test("launcher_preflight: docker CLI then daemon, then the module checks in order", () => {
  const env = stubDocker(mkdtempSync(join(tmpdir(), "launcherlib-pf-")));
  const noCli = bashProbe("source bin/lib/launcherlib.sh; PATH=/nonexistent-dir launcher_preflight");
  assert.equal(noCli.status, 1);
  assert.match(noCli.stderr, /docker CLI not found — is colima installed\? \(brew install colima docker && colima start\)/);

  const deadDaemon = bashProbe("source bin/lib/launcherlib.sh; launcher_preflight", { env });
  assert.equal(deadDaemon.status, 1);
  assert.match(deadDaemon.stderr, /docker daemon unreachable — is colima running\? \(colima start\)/);

  const lib = readFileSync(LIB, "utf8");
  const order = [
    ["docker info", lib.indexOf("docker info")],
    ["nd_require_host_platform", lib.indexOf("nd_require_host_platform")],
    ["proxy store gate", lib.indexOf('[[ ! -f "$PROXY_STORE_DIR/providers.json" ]]')],
    ["proxylifecycle check", lib.indexOf("proxylifecycle.mjs check")],
    ["env_check_permissions (.env, optional-legacy)", lib.indexOf('env_check_permissions "$ENVF"')],
    ["env_refuse_proxy_provider_env_entries", lib.indexOf('env_refuse_proxy_provider_env_entries "$ENVF"')],
    ["env_refuse_proxy_valued_nonprovider_entries", lib.indexOf('env_refuse_proxy_valued_nonprovider_entries "$ENVF"')],
    ["env_refuse_proxy_provider_forward_entries", lib.indexOf('env_refuse_proxy_provider_forward_entries "$FWD"')],
    ["env_require_forward GH_TOKEN", lib.indexOf('env_require_forward "$FWD" GH_TOKEN')],
    ["env_check_forward_names", lib.indexOf('env_check_forward_names "$ENVF" "$FWD"')],
    ["env_assert_key_agreement (store-derived)", lib.indexOf('env_assert_key_agreement "$MODELS"')],
  ];
  assert.ok(order[0][1] >= 0 && order.every(([, i]) => i > 0), "all preflight gates present");
  for (let i = 1; i < order.length; i++) assert.ok(order[i][1] > order[i - 1][1], `${order[i][0]} must follow ${order[i - 1][0]}`);
  assert.ok(!/env_require_provider_keys|env_warn_legacy_provider_keys/.test(lib), "#357: the store's providers.json is the one key-name source — the .env key gates are gone");
  const fwdTokenChecks = lib.split('env_require_forward "$FWD" GH_TOKEN').length - 1;
  assert.equal(fwdTokenChecks, 1, "proxy branch: GH_TOKEN required from the store forward list (#337)");
  assert.match(lib, /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/, "#357: key names derive from the store's providers.json");
  assert.match(lib, /env_assert_key_agreement "\$MODELS"/, "agreement checks models.json against the store-derived names");
  assert.match(lib, /proxylifecycle\.mjs check/, "the proxy-store branch must validate the store via the module");
});

test("launcher_ensure_image: per-kind shape (stamp, pi-state, smoke battery) and the refusal ladder", () => {
  const dir = mkdtempSync(join(tmpdir(), "launcherlib-ens-"));
  try {
    copyModules(dir);
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, "bin", "tui.sh"), "#!/usr/bin/env bash\n");
    writeFileSync(join(dir, ".sandcastle", "tui.mts"), "export const runner = 'x';\n// imageName: \"sandcastle:tui-fixture\"\n");
    writeFileSync(join(dir, ".sandcastle", "main.mts"), "export const runner = 'x';\n// imageName: sandcastle:afk-fixture\n");
    const df = join(dir, ".sandcastle", "Dockerfile");
    const dfa = join(dir, ".sandcastle", "Dockerfile.afk");
    writeFileSync(df, "FROM scratch\n");
    writeFileSync(dfa, "FROM scratch\n");
    writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), "#!/bin/sh\n");
    writeFileSync(join(dir, ".sandcastle", "models.json"), "{}\n");

    const run = (script) => bashProbe(`source bin/lib/launcherlib.sh\n${script}`, { cwd: dir, env: stubDocker(dir) });

    const unknownKind = run('launcher_ensure_image .sandcastle/tui.mts .sandcastle/Dockerfile sideways');
    assert.equal(unknownKind.status, 1);
    assert.match(unknownKind.stderr, /unknown image kind 'sideways' — fix the launcher \(bin\/lib\/launcherlib\.sh knows tui, afk\)\./);

    const noRunner = run('launcher_ensure_image .sandcastle/absent.mts .sandcastle/Dockerfile tui');
    assert.equal(noRunner.status, 1);
    assert.match(noRunner.stderr, /\.sandcastle\/absent\.mts missing — run bin\/init-repo\.sh to provision\./);

    const noInputs = run('launcher_ensure_image .sandcastle/tui.mts .sandcastle/Dockerfile.missing tui');
    assert.equal(noInputs.status, 1);
    assert.match(noInputs.stderr, /interactive image inputs missing \(\.sandcastle\/Dockerfile\.missing \/ \.sandcastle\/entrypoint\.sh\) — run bin\/init-repo\.sh to provision\./);

    rmSync(join(dir, ".sandcastle", "models.json"));
    const noModels = run('launcher_ensure_image .sandcastle/tui.mts .sandcastle/Dockerfile tui');
    assert.equal(noModels.status, 1);
    assert.match(noModels.stderr, /\.sandcastle\/models\.json missing — run bin\/init-repo\.sh to provision \(it copies your host ~\/\.pi\/agent\/models\.json into the repo\)\./);
    writeFileSync(join(dir, ".sandcastle", "models.json"), "{}\n");

    const staleStamp = run('PIMIRROR_TPL_SHA_DOCKERFILE=deadbeef launcher_ensure_image .sandcastle/tui.mts .sandcastle/Dockerfile tui');
    assert.equal(staleStamp.status, 1);
    assert.match(staleStamp.stderr, /\.sandcastle\/Dockerfile was rendered from an older template — run bin\/init-repo\.sh to re-render, then relaunch\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the two consumed sentences are baked verbatim (stamp + refresh refusals carry $df)", () => {
  const lib = readFileSync(LIB, "utf8");
  assert.ok(lib.includes("$df was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch."));
  assert.ok(lib.includes("pimirror_refresh failed on $df (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render."));
});

test("the lib sources only shipped modules and no launcher runs its own preamble checks", () => {
  const lib = readFileSync(LIB, "utf8");
  for (const m of ["envcheck", "nodedeps", "tsname", "image/imagebuild", "image/pimirror"]) {
    assert.match(lib, new RegExp(`source bin/lib/${m}\\.sh 2>/dev/null`), `launcherlib.sh must source ${m}.sh with the shipped guard`);
  }
  for (const tpl of ["tui.sh.tpl", "afk.sh.tpl"]) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", tpl), "utf8");
    assert.ok(!src.includes("docker info"), `${tpl} must not hand-copy the docker gate`);
    assert.ok(!src.includes("env_check_permissions"), `${tpl} must not hand-copy the env gate`);
    assert.ok(!src.includes("pimirror_stamp_ok"), `${tpl} must not hand-copy the stamp gate`);
    assert.match(src, /source bin\/lib\/launcherlib\.sh 2>\/dev\/null/, `${tpl} must source the shared preamble`);
  }
});

test("#528 launcher_ensure_image narrates a pimirror refresh change before ensuring the image", () => {
  const dir = mkdtempSync(join(tmpdir(), "launcherlib-refresh-"));
  try {
    copyModules(dir);
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "tui.mts"), "export const runner = 'x';\n// imageName: \"sandcastle:tui-fixture\"\n");
    writeFileSync(join(dir, ".sandcastle", "Dockerfile"), "FROM scratch\n");
    writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), "#!/bin/sh\n");
    writeFileSync(join(dir, ".sandcastle", "models.json"), "{}\n");
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(dir)}`,
      `source ${JSON.stringify(LIB)}`,
      'pimirror_stamp_ok() { return 0; }',
      'pimirror_refresh() { printf changed; }',
      'ENSURE_ARGS=""',
      'image_ensure() { ENSURE_ARGS="$*"; }',
      'PIMIRROR_TPL_SHA_DOCKERFILE=stub-sha',
      'REBUILD=0',
      'launcher_ensure_image .sandcastle/tui.mts .sandcastle/Dockerfile tui 0 > out.txt 2> err.txt',
      '{ printf "ensure=%s\\n" "$ENSURE_ARGS"; } >> out.txt',
      "",
    ].join("\n");
    const r = bashProbe(script, { cwd: ROOT, env: stubDocker(dir) });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}\nstdout:\n${r.stdout}`);
    const out = readFileSync(join(dir, "out.txt"), "utf8");
    assert.match(out, /^==> Host pi versions drifted from \.sandcastle\/Dockerfile — re-pinned; image rebuilds this launch\.$/m,
      "the changed-refresh note prints before the image is ensured");
    assert.match(out, /^ensure=sandcastle:tui-fixture \.sandcastle\/Dockerfile \.sandcastle\/entrypoint\.sh \.sandcastle\/\.image-build-hash \.sandcastle\/\.pi-state 0 $/m,
      "the interactive freshness set (including the rebuild flag) is handed to image_ensure");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
