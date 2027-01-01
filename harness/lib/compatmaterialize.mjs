import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cpTree } from "./cptree.mjs";
import { linkNodeModules } from "./compatfarm.mjs";
import { CANARY, ERA_MODEL_REF, HOST_STATE, INSTALLER, NPM_EXTENSIONS, SCAFFOLD, SPAWN_TIMEOUT, TOOLS, sh } from "./compatenv.mjs";

export function materialize(work, { modelRefMutation = "" } = {}) {
  assert(work?.length > 0, `materialize built the fixture repository, its home and its PATH under ${JSON.stringify(work)}, and an empty value builds them beside the harness — two runs sharing a working directory overwrite each other's fixture mid-round-trip`);
  assert(typeof modelRefMutation === "string", `materialize was told to rewrite the era MODEL_REF to ${JSON.stringify(modelRefMutation)}, and the value is interpolated into a TypeScript string literal — a non-string writes an unquoted value into tui.mts and the file stops parsing`);
  const repo = join(work, "repo");
  const hostEnv = join(repo, ".sandcastle", ".env");
  cpTree(SCAFFOLD, repo, { recursive: true });
  cpTree(join(HOST_STATE, "sandcastle.env"), hostEnv);
  chmodSync(hostEnv, 0o600);
  for (const name of ["image-build-hash", "image-build-hash-afk"]) {
    cpTree(join(HOST_STATE, name), join(repo, ".sandcastle", `.${name}`));
  }
  appendFileSync(hostEnv, `${CANARY}\n`);
  if (modelRefMutation) {
    const tuiPath = join(repo, ".sandcastle", "tui.mts");
    const era = `const MODEL_REF = "${ERA_MODEL_REF}";`;
    const mutated = `const MODEL_REF = "${modelRefMutation}";`;
    const bytes = readFileSync(tuiPath, "utf8");
    assert.ok(bytes.includes(era), "the era tui.mts must carry the qualified MODEL_REF the mutation replaces");
    writeFileSync(tuiPath, bytes.replace(era, mutated));
  }
  const init = sh(
    "git init -q" +
      " && git config user.email compat-fixture@example.invalid" +
      " && git config user.name 'compat fixture'" +
      " && git add -A && git commit -qm 'provisioned host state at the pinned era'",
    { cwd: repo },
  );
  assert.equal(init.status, 0, `fixture repo materialization failed: ${init.stderr}`);
  linkNodeModules(join(repo, "node_modules"));
  const home = provisionHome(work);
  const pathDir = provisionPath(work);
  const tmp = join(work, "tmp");
  mkdirSync(tmp, { recursive: true });
  return { repo, home, pathDir, tmp };
}

function provisionHome(work) {
  assert(work?.length > 0, `provisionHome built the fixture's HOME under ${JSON.stringify(work)}, and an empty value builds it beside the harness — the installer then reads the real user's pi configuration instead of the fixture's`);
  assert(NPM_EXTENSIONS.length > 0, `provisionHome stubbed ${JSON.stringify(NPM_EXTENSIONS.length)} npm extensions into the fixture HOME, and an empty list leaves a HOME with no extensions installed — a run that depends on one reports a missing extension rather than exercising the stub`);
  const home = join(work, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules"), { recursive: true });
  cpTree(join(SCAFFOLD, ".sandcastle", "models.json"), join(home, ".pi", "agent", "models.json"));
  const eraSep = ERA_MODEL_REF.indexOf("/");
  assert(eraSep > 0, `provisionHome split ERA_MODEL_REF ${JSON.stringify(ERA_MODEL_REF)} into the fixture settings.json's defaultProvider/defaultModel, and a value with no "/" would write an empty provider — the installer's derived-model gate would then refuse the round trip this fixture exists to exercise`);
  writeFileSync(
    join(home, ".pi", "agent", "settings.json"),
    JSON.stringify({ defaultProvider: ERA_MODEL_REF.slice(0, eraSep), defaultModel: ERA_MODEL_REF.slice(eraSep + 1) }, null, 2),
  );
  const writes = NPM_EXTENSIONS.map((pkg) => {
    const pkgDir = join(home, ".pi", "agent", "npm", "node_modules", pkg);
    return `mkdir -p ${JSON.stringify(pkgDir)} && printf '%s\\n' ${JSON.stringify(JSON.stringify({ name: pkg, version: "9.9.9" }) + "\\n")} > ${JSON.stringify(join(pkgDir, "package.json"))}`;
  }).join(" && ");
  const pkgs = spawnSync("bash", ["-c", writes], { encoding: "utf8" });
  assert.equal(pkgs.status, 0, `extension stubs failed: ${pkgs.stderr}`);
  return home;
}

function provisionPath(work) {
  assert(work?.length > 0, `provisionPath built the fixture's PATH under ${JSON.stringify(work)}, and an empty value builds it beside the harness — the neutralised docker, gh, npm and pi stubs then sit on a PATH other runs are using`);
  assert(TOOLS.length > 0, `provisionPath linked ${JSON.stringify(TOOLS.length)} tools into the fixture's PATH, and an empty list leaves a PATH holding only the four stubs — every script the installer runs fails on a missing command before it reaches the behaviour under test`);
  const pathDir = join(work, "path");
  mkdirSync(pathDir);
  const tools = spawnSync(
    "bash",
    [
      "-c",
      `dir=${JSON.stringify(pathDir)}\nfor t in "$@"; do for b in /usr/bin /bin /usr/local/bin /opt/homebrew/bin; do if [ -e "$b/$t" ]; then ln -s "$b/$t" "$dir/$t"; break; fi; done; done`,
      "tools",
      ...TOOLS,
    ],
    { encoding: "utf8" },
  );
  assert.equal(tools.status, 0, `tool symlink farm failed: ${tools.stderr}`);
  writeFileSync(join(pathDir, "docker"), "#!/bin/sh\ncase \"$1\" in info) exit 0; esac\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(pathDir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(pathDir, "npm"), '#!/bin/sh\nprintf "npm neutralized: the offline harness must not invoke npm\\n" >&2\nexit 127\n', { mode: 0o755 });
  writeFileSync(join(pathDir, "pi"), "#!/bin/sh\necho 1.2.3\n", { mode: 0o755 });
  return pathDir;
}

export function runInstaller(m) {
  assert(m !== null && typeof m === "object", `runInstaller ran the installer over ${JSON.stringify(m)}, and it reads the fixture's repository, PATH and HOME off that value — anything else spawns the installer with no environment and the run reports a failure the installer never produced`);
  assert(m.repo?.length > 0 && m.pathDir?.length > 0, `runInstaller ran the installer over the fixture at ${JSON.stringify(m.repo)} with the PATH at ${JSON.stringify(m.pathDir)}, and an empty one of those cds into the harness or hands the installer the host's PATH — the round-trip then measures the host rather than the fixture`);
  assert(m.tmp?.length > 0, `runInstaller gave the installer the TMPDIR at ${JSON.stringify(m.tmp)}, and an empty one hands it the host TMPDIR — the installer's afk-init.* scratch then lives beside every other suite's tmpdir, and the init-repo-ladder canary races it (#2226)`);
  const r = spawnSync("bash", [INSTALLER, m.repo, "--skip-build"], {
    encoding: "utf8",
    cwd: m.repo,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: m.pathDir, HOME: m.home, TMPDIR: m.tmp },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
