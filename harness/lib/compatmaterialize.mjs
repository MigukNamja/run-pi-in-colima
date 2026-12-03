import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "./cptree.mjs";
import { linkNodeModules } from "./compatfarm.mjs";
import { CANARY, ERA_MODEL_REF, HOST_STATE, INSTALLER, NPM_EXTENSIONS, SCAFFOLD, SPAWN_TIMEOUT, TOOLS, sh } from "./compatenv.mjs";

export function materialize(work, { modelRefMutation = "" } = {}) {
  const repo = join(work, "repo");
  cpTree(SCAFFOLD, repo, { recursive: true });
  cpTree(join(HOST_STATE, "sandcastle.env"), join(repo, ".sandcastle", ".env"));
  chmodSync(join(repo, ".sandcastle", ".env"), 0o600);
  for (const name of ["image-build-hash", "image-build-hash-afk"]) {
    cpTree(join(HOST_STATE, name), join(repo, ".sandcastle", `.${name}`));
  }
  appendFileSync(join(repo, ".sandcastle", ".env"), `${CANARY}\n`);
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
  return { repo, home, pathDir };
}

function provisionHome(work) {
  const home = join(work, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules"), { recursive: true });
  cpTree(join(SCAFFOLD, ".sandcastle", "models.json"), join(home, ".pi", "agent", "models.json"));
  const writes = NPM_EXTENSIONS.map((pkg) => {
    const pkgDir = join(home, ".pi", "agent", "npm", "node_modules", pkg);
    return `mkdir -p ${JSON.stringify(pkgDir)} && printf '%s\\n' ${JSON.stringify(JSON.stringify({ name: pkg, version: "9.9.9" }) + "\\n")} > ${JSON.stringify(join(pkgDir, "package.json"))}`;
  }).join(" && ");
  const pkgs = spawnSync("bash", ["-c", writes], { encoding: "utf8" });
  assert.equal(pkgs.status, 0, `extension stubs failed: ${pkgs.stderr}`);
  return home;
}

function provisionPath(work) {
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
  writeFileSync(join(pathDir, "docker"), "#!/bin/sh\ncase \"$1\" in info) exit 0; esac\nexit 1\n");
  writeFileSync(join(pathDir, "gh"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(pathDir, "npm"), '#!/bin/sh\nprintf "npm neutralized: the offline harness must not invoke npm\\n" >&2\nexit 127\n');
  writeFileSync(join(pathDir, "pi"), "#!/bin/sh\necho 1.2.3\n");
  for (const shim of ["docker", "gh", "npm", "pi"]) chmodSync(join(pathDir, shim), 0o755);
  return pathDir;
}

export function runInstaller(m) {
  const r = spawnSync("bash", [INSTALLER, m.repo, "--skip-build"], {
    encoding: "utf8",
    cwd: m.repo,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: m.pathDir, HOME: m.home, TMPDIR: tmpdir() },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
