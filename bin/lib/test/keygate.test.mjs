import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderableModelsFiles } from "../../../harness/lib/modelsmodes.mjs";
import { tplSha } from "../../../harness/lib/tplsha.mjs";
import { copyProxyFamily } from "../../../harness/lib/proxymodules.mjs";
import { writeStampValues, seedTsx } from "../../../harness/lib/stampvalues.mjs";

const TUI_SH = resolve(import.meta.dirname, "..", "..", "..", "bin", "tui.sh");
const ROOT = resolve(import.meta.dirname, "..", "..", "..");

function rmFixtureSync(p) {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    return;
  }
}
const AFK_SH = resolve(import.meta.dirname, "..", "..", "..", "bin", "afk.sh");
const TPL_TUI_SH = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "tpl", "tui.sh.tpl");
const ENVCHECK = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envcheck.sh");
const ENVLIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envchecklib");
const LAUNCHERLIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh");
const HERDRRELEASE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "herdrrelease.sh");
const IMAGEBUILD = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "imagebuild.sh");
const PIMIRROR = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "pimirror.sh");
const NODEDEPS = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "nodedeps.sh");
const TSNAME = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "tsname.sh");
const AFKSYNC = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afksync.sh");
const AFKLOG = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");
const AFKREPORT = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkreport.sh");
const AFKLOGROTATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklogrotate.sh");
const RUNLOG = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkrunlog.sh");
const ADVISORSTAGE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "advisorstage.sh");
const SECRETGATE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "secretgate.sh");
const SEAMCONTRACT = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "seamcontract.sh");

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:keygate" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:keygate-afk" } });\n';
const stamp = (tpl) => `# render stamp: tpl ${tpl} sha256:${tplSha(tpl)} — template changed? run bin/init-repo.sh\n`;
const DF =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "RUN cd /home/agent && for p in \"pi-web-access@9.9.9\"  ; do pi install \"npm:$p\" --no-approve || exit 1; done\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.tpl");
const DF_AFK =
  "FROM scratch\n" +
  "RUN npm install -g @earendil-works/pi-coding-agent@9.9.9\n" +
  "COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh\n" +
  stamp("Dockerfile.afk.tpl");
const EPI = "#!/bin/sh\nexec \"$@\"\n";
const MODELS = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
  },
});

function sandbox(envContent, storeOpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "keygate-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init", { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "stub"));
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "pi"), 0o755);
  copyFileSync(TUI_SH, join(dir, "bin", "tui.sh"));
  copyFileSync(LAUNCHERLIB, join(dir, "bin", "lib", "launcherlib.sh"));
  copyFileSync(AFK_SH, join(dir, "bin", "afk.sh"));
  chmodSync(join(dir, "bin", "tui.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  copyFileSync(ENVCHECK, join(dir, "bin", "lib", "envcheck.sh"));
  cpSync(ENVLIB, join(dir, "bin", "lib", "envchecklib"), { recursive: true });
  copyFileSync(HERDRRELEASE, join(dir, "bin", "lib", "herdrrelease.sh"));
  copyFileSync(IMAGEBUILD, join(dir, "bin", "lib", "imagebuild.sh")); copyFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "repowisepin.sh"), join(dir, "bin", "lib", "repowisepin.sh"));
  copyFileSync(PIMIRROR, join(dir, "bin", "lib", "pimirror.sh")); cpSync(join(import.meta.dirname, "..", "..", "..", "bin", "lib", "pimirrorlib"), join(dir, "bin", "lib", "pimirrorlib"), { recursive: true }); writeStampValues(join(dir, "bin", "lib", "pimirrorlib")); cpSync(join(import.meta.dirname, "..", "..", "..", "bin", "lib", "imagebuildlib"), join(dir, "bin", "lib", "imagebuildlib"), { recursive: true });
  copyFileSync(NODEDEPS, join(dir, "bin", "lib", "nodedeps.sh")); copyFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "platform.sh"), join(dir, "bin", "lib", "platform.sh"));
  copyFileSync(TSNAME, join(dir, "bin", "lib", "tsname.sh"));
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh")); cpSync(join(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkreportlib"), join(dir, "bin", "lib", "afkreportlib"), { recursive: true });
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(RUNLOG, join(dir, "bin", "lib", "afkrunlog.sh"));
  copyFileSync(ADVISORSTAGE, join(dir, "bin", "lib", "advisorstage.sh"));
  copyFileSync(SECRETGATE, join(dir, "bin", "lib", "secretgate.sh"));
  copyFileSync(SEAMCONTRACT, join(dir, "bin", "lib", "seamcontract.sh"));
  const dockerStub = join(dir, "stub", "docker");
  const npxStub = join(dir, "stub", "npx");
  writeFileSync(dockerStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\nexit 0\n');
  writeFileSync(npxStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\nexit 0\n');
  const curlStub = join(dir, "stub", "curl");
  writeFileSync(curlStub, '#!/usr/bin/env bash\nexit 22\n');
  const ghStub = join(dir, "stub", "gh");
  writeFileSync(ghStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$GH_LOG"\nexit 0\n');
  chmodSync(dockerStub, 0o755);
  chmodSync(npxStub, 0o755); seedTsx(dir);
  chmodSync(curlStub, 0o755);
  chmodSync(ghStub, 0o755);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) {
    copyFileSync(resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", mod), join(dir, ".sandcastle", mod));
  }
  copyProxyFamily(join(dir, ".sandcastle"));
  const home = join(dir, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", "pi-web-access", "package.json"), JSON.stringify({ name: "pi-web-access", version: "9.9.9" }) + "\n");
  writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS);
  writeFileSync(join(dir, ".sandcastle", "prompt.md"), "gh issue list\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
  writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
  const piStub = join(dir, "stub", "pi");
  writeFileSync(piStub, '#!/usr/bin/env bash\nprintf "%s\\n" "9.9.9"\n');
  chmodSync(piStub, 0o755);
  spawnSync(
    "bash",
    [
      "-c",
      'source "$LIB" && ' +
        'pi_state_write .sandcastle/.pi-state "$(pi_state_manifest .sandcastle/Dockerfile)" && ' +
        'pi_state_write .sandcastle/.pi-state-afk "$(pi_state_manifest .sandcastle/Dockerfile.afk)"',
      "fixture-pi-state",
    ],
    { cwd: dir, env: { ...process.env, LIB: IMAGEBUILD, PATH: `${join(dir, "stub")}:${process.env.PATH}`, HOME: home } },
  );
  if (storeOpts.store !== null) {
    const storeDir = join(home, ".sandcastle-secrets");
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(
      join(storeDir, "providers.json"),
      JSON.stringify({
        version: 1,
        providers: {
          greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 8081, apiKeyEnv: "GREENPT_API_KEY" },
          kapitsa: { upstream: "https://api.kapitsa.invalid/v1", port: 8082, apiKeyEnv: "KAPITSA_API_KEY" },
          tensorx: { upstream: "https://api.tensorx.invalid/v1", port: 8083, apiKeyEnv: "TENSORX_API_KEY" },
        },
      }, null, 2) + "\n",
    );
    writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n");
    chmodSync(join(storeDir, "provider-keys.env"), 0o600);
    if (storeOpts.forwards !== null) {
      writeFileSync(join(storeDir, "forwards.env"), storeOpts.forwards ?? "GH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n");
      chmodSync(join(storeDir, "forwards.env"), 0o600);
    }
  }
  setEnv(dir, envContent);
  return dir;
}

function setEnv(dir, envContent) {
  const f = join(dir, ".sandcastle", ".env");
  if (envContent === null) rmSync(f, { force: true });
  else if (envContent !== undefined) writeFileSync(f, envContent);
  if (existsSync(f)) chmodSync(f, 0o600);
}

function launch(dir, script) {
  const home = join(dir, "home");
  const outPath = join(dir, "spawn-stdout.txt");
  const errPath = join(dir, "spawn-stderr.txt");
  const outFd = openSync(outPath, "w");
  const errFd = openSync(errPath, "w");
  let r;
  try {
    r = spawnSync("bash", [join(dir, "bin", script)], {
      encoding: "utf8",
      cwd: dir,
      timeout: 60000,
      stdio: ["ignore", outFd, errFd],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${join(dir, "stub")}:${process.env.PATH}`,
        DOCKER_LOG: join(dir, "docker.log"),
        NPX_LOG: join(dir, "npx.log"),
        GH_LOG: join(dir, "gh.log"),
      },
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  r.stdout = readFileSync(outPath, "utf8");
  r.stderr = readFileSync(errPath, "utf8");
  return r;
}

const refusalLine = (r) => {
  const lines = (r.stderr || "")
    .split("\n")
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  const i = lines.findIndex((l) => l.startsWith("ERROR: "));
  if (i === -1) return undefined;
  let j = i + 1;
  while (j < lines.length && lines[j] !== "") j++;
  return lines.slice(i, j).join("\n");
};
const npxLog = (dir) => (existsSync(join(dir, "npx.log")) ? readFileSync(join(dir, "npx.log"), "utf8").trim().split("\n").filter(Boolean) : []);


const CASES = [
  {
    name: "store absent (#357: launching fails closed)",
    store: { store: null },
    key: "no credential-proxy store at", reason: "bin/bootstrap-store.sh", extra: ["bin/migrate-proxy-stage1.sh", "the store is the one credential source"],
  },
  {
    name: "GH_TOKEN missing from the store's forwards.env",
    store: { forwards: "TAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n" },
    key: "GH_TOKEN", reason: "not supplied by", extra: ["add GH_TOKEN=value to", "the one source of the value in proxy mode"],
  },
  {
    name: "provider key line pasted into .env (proxy mode is names-only)",
    env: "GREENPT_API_KEY=sk_valid_key\n",
    key: "GREENPT_API_KEY", reason: "in proxy mode the runner must never see these names", extra: ["keys belong in the credential-proxy store", "delete the line(s) from .sandcastle/.env"],
  },
  {
    name: "provider key value pasted into forwards.env (#343)",
    store: { forwards: "GH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\nGREENPT_API_KEY=sk_valid_key\n" },
    key: "GREENPT_API_KEY", reason: "provider key line(s) for [GREENPT_API_KEY] in", extra: ["nothing that names a provider key may ride the declared-name forward list", "provider keys never forward"],
  },
];

for (const c of CASES) {
  for (const script of ["afk.sh", "tui.sh"]) {
    test(`refusal matrix / ${c.name} → ${script} refuses, build never invoked`, () => {
      const dir = sandbox(c.env ?? null, c.store ?? {});
      try {
        const r = launch(dir, script);
        assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
        const line = refusalLine(r);
        assert.ok(line, "refusal must go to stderr as an ERROR line");
        assert.ok(line.includes(c.key), `refusal must name the violated gate: ${line}`);
        assert.ok(line.includes(c.reason), `refusal must state the reason (${c.reason}): ${line}`);
        for (const frag of c.extra) {
          assert.ok(line.includes(frag), `refusal must carry: ${frag}: ${line}`);
        }
        assert.ok(line.includes("re-run"), `refusal must state the fix: ${line}`);
        const secret = (c.env ?? c.store?.forwards ?? "").match(/ghp_valid_token|sk_valid_key/);
        if (secret) assert.ok(!r.stderr.includes(secret[0]) && !r.stdout.includes(secret[0]), "the value must never be echoed");
        assert.deepEqual(npxLog(dir), [], "the image build must never be invoked on a refused launch");
      } finally {
        rmFixtureSync(dir);
      }
    });
  }
}

for (const c of CASES) {
  test(`refusal text is identical between the AFK and interactive launchers / ${c.name}`, () => {
    const a = sandbox(c.env ?? null, c.store ?? {});
    const t = sandbox(c.env ?? null, c.store ?? {});
    try {
      const la = launch(a, "afk.sh");
      const lt = launch(t, "tui.sh");
      const norm = (r) => (refusalLine(r) ?? "").replace(/keygate-[A-Za-z0-9]+\/home/g, "<FIXTURE>/home");
      assert.equal(norm(la), norm(lt), "refusal wording must be single-sourced in the module");
      assert.match(refusalLine(la), /ERROR: /, "the module owns the refusal rendering in both launchers");
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(t, { recursive: true, force: true });
    }
  });
}

test("#126: an absent .env is FINE since #357 — the store is the one source, both launchers exec", () => {
  const afk = sandbox(null);
  try {
    assert.ok(!existsSync(join(afk, ".sandcastle", ".env")), "the fixture ships no .env at all");
    const r = launch(afk, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch with no .env (the store's forwards.env is the one manifest): ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for a store-only launch");
    assert.deepEqual(npxLog(afk), ["--offline --no tsx .sandcastle/main.mts"], "the runner is exec'd");
  } finally {
    rmSync(afk, { recursive: true, force: true });
  }
  const tui = sandbox(null);
  try {
    assert.ok(!existsSync(join(tui, ".sandcastle", ".env")), "the fixture ships no .env at all");
    const r = launch(tui, "tui.sh");
    assert.equal(r.status, 0, `tui.sh must launch with no .env (the store's forwards.env is the one manifest): ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for a store-only launch");
    assert.deepEqual(npxLog(tui), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd");
  } finally {
    rmSync(tui, { recursive: true, force: true });
  }
});

test("#357: a stray .env from the pre-#357 era is the user's file — names-only lines pass, valued provider lines refuse, values never echoed", () => {
  const dir = sandbox("GH_TOKEN=\nTAILSCALE_AUTHKEY=\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `a names-only .env must not refuse the launch: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the de-keyed legacy file");
    assert.deepEqual(npxLog(dir), ["--offline --no tsx .sandcastle/main.mts"], "the runner is exec'd");
  } finally {
    rmFixtureSync(dir);
  }
});

const MODELS_EMPTY_ZETA = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
  },
});

const MODELS_EMPTY_GREENPT = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
  },
});

const MODELS_SOFT_SHAPES = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    omega: { baseUrl: "https://example.invalid", models: [] },
  },
});

test("#113: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at run start)", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_ZETA);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), "stale\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /empty-string apiKey/, `refusal must name the class: ${line}`);
    assert.match(line, /zeta/, "refusal must name the provider");
    assert.match(line, /before any image build/, "refusal must state the fail-early guarantee");
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/^build /m.test(dlog), `the image build must never be invoked on an empty credential: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#113: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#113: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--offline --no tsx .sandcastle/main.mts"], "the runner is exec'd as before");
  } finally {
    rmFixtureSync(dir);
  }
});


test("#124: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at TUI start)", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_ZETA);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /empty-string apiKey/, `refusal must name the class: ${line}`);
    assert.match(line, /zeta/, "refusal must name the provider");
    assert.match(line, /before any image build/, "refusal must state the fail-early guarantee");
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/build/.test(dlog), `the image build must never be invoked on an empty credential: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#124: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#124: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox(null);
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd as before");
  } finally {
    rmFixtureSync(dir);
  }
});


test("#126: a non-0600 .env (the user's stray file) still refuses the launch at BOTH launchers (was warn-only, #114)", () => {
  const afk = sandbox(null);
  writeFileSync(join(afk, ".sandcastle", ".env"), "GH_TOKEN=\n");
  try {
    chmodSync(join(afk, ".sandcastle", ".env"), 0o644);
    const r = launch(afk, "afk.sh");
    assert.equal(r.status, 1, `afk.sh must refuse a world-readable .env; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /^ERROR: /, "afk.sh's refusal comes from the module's rendering");
    assert.match(line, /is not 0600 — chmod 600/, "the refusal must name the rule and the fix");
    assert.ok(!r.stderr.includes("sk_valid_key") && !r.stdout.includes("sk_valid_key"), "the value must never be echoed");
    assert.deepEqual(npxLog(afk), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmSync(afk, { recursive: true, force: true });
  }
  const tui = sandbox(null);
  writeFileSync(join(tui, ".sandcastle", ".env"), "GH_TOKEN=\n");
  try {
    chmodSync(join(tui, ".sandcastle", ".env"), 0o644);
    const r = launch(tui, "tui.sh");
    assert.equal(r.status, 1, `tui.sh must refuse a world-readable .env; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /^ERROR: /, "tui.sh's refusal comes from the module's rendering");
    assert.match(line, /is not 0600 — chmod 600/, "the refusal must name the rule and the fix");
    assert.ok(!r.stderr.includes("sk_valid_key") && !r.stdout.includes("sk_valid_key"), "the value must never be echoed");
    assert.deepEqual(npxLog(tui), [], "no build, no run — the refusal is pre-flight");
  } finally {
    rmSync(tui, { recursive: true, force: true });
  }
});

test("#126: the two launchers' 0600 refusals are word-identical (module-owned, cannot drift)", () => {
  const a = sandbox(null);
  const t = sandbox(null);
  writeFileSync(join(a, ".sandcastle", ".env"), "GH_TOKEN=\n");
  writeFileSync(join(t, ".sandcastle", ".env"), "GH_TOKEN=\n");
  try {
    chmodSync(join(a, ".sandcastle", ".env"), 0o644);
    chmodSync(join(t, ".sandcastle", ".env"), 0o644);
    const la = launch(a, "afk.sh");
    const lt = launch(t, "tui.sh");
    const wa = (la.stderr || "").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")).find((l) => l.includes("is not 0600"));
    const wt = (lt.stderr || "").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")).find((l) => l.includes("is not 0600"));
    assert.ok(wa && wt, "both launchers must refuse");
    assert.equal(wa.trim(), wt.trim(), "the wording lives only in the module");
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(t, { recursive: true, force: true });
  }
});


test("#219/#357: missing TAILSCALE_AUTHKEY from the store's forwards.env refuses bin/tui.sh BEFORE any build — value never echoed", () => {
  const dir = sandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /TAILSCALE_AUTHKEY is required for this launch but not supplied by .*forwards\.env/);
    assert.match(line, /add TAILSCALE_AUTHKEY=value to/);
    assert.match(line, /the one source of the value in proxy mode/);
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/^build /m.test(dlog), `the image build must never be invoked on a missing launcher key: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmFixtureSync(dir);
  }
});

test("#219/#357: the SAME forwards.env (GH_TOKEN only) launches bin/afk.sh — the key is required by the tui launcher alone (D5)", () => {
  const dir = sandbox(null, { forwards: "GH_TOKEN=ghp_valid_token\n" });
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch without TAILSCALE_AUTHKEY: ${r.stderr}`);
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY"), "afk.sh must not mention the tui-scoped key");
    assert.deepEqual(npxLog(dir), ["--offline --no tsx .sandcastle/main.mts"], "the runner is exec'd; no refusal");
  } finally {
    rmFixtureSync(dir);
  }
});


test("valid keys → afk.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox(null);
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--offline --no tsx .sandcastle/main.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmFixtureSync(dir);
  }
});

test("valid keys → tui.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox(null);
  try {
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmFixtureSync(dir);
  }
});

function templateBody() {
  return readFileSync(TPL_TUI_SH, "utf8");
}

function modelsCandidates(root) {
  return renderableModelsFiles(root);
}

test("committed bin/tui.sh stays byte-identical to the RENDERED installer template (lockstep)", () => {
  const candidates = modelsCandidates(ROOT);
  assert.ok(candidates.length > 0, "no models.json to render from — the committed fixture must exist");
  const shquote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const body =
    'set -euo pipefail\n' +
    'cd "$1"\n' +
    'SCRATCH="$(mktemp -d)"\n' +
    'trap \'rm -rf "$SCRATCH"\' EXIT\n' +
    'source bin/lib/render.sh\n' +
    'source bin/lib/sentences.sh\n' +
    'source bin/lib/providerkeys.sh\n' +
    'pk_parse "$2"\n' +
    '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$2 is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
    'render_template "$SCRATCH/tui.sh.rendered" bin/lib/tpl/tui.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
    'cmp "$SCRATCH/tui.sh.rendered" bin/tui.sh\n';
  const driver = [
    "set -u",
    "fail=0",
    ...candidates.map(
      (models) =>
        `if ! bash -c ${shquote(body)} lockstep ${JSON.stringify(ROOT)} ${JSON.stringify(models)} 2>&1; then printf 'DIVERGED ${JSON.stringify(models)}\\n'; fail=1; fi`,
    ),
    "exit $fail",
  ].join("\n");
  const r = spawnSync("bash", ["-c", driver], { encoding: "utf8" });
  assert.equal(r.status, 0, `live launcher and rendered template diverged:\n${r.stdout}`);
});

test("template + committed launcher: the no-arg shared preflight gates via the module — the store owns the names (#357), naive grep gone", () => {
  const body = templateBody();
  const live = readFileSync(TUI_SH, "utf8");
  const lib = readFileSync(LAUNCHERLIB, "utf8");
  assert.match(body, /^launcher_preflight$/m, "the template must call the shared preflight with no arguments (the store derives the names, #357)");
  assert.ok(!/__PROVIDER_KEY_NAMES__/.test(body), "the template must not receive a key-name render arg (#357)");
  assert.ok(!body.includes("launcher_preflight GREENPT_API_KEY"), "the template must not hardcode the credential-name list");
  assert.match(lib, /env_assert_key_agreement "\$MODELS"/, "the shared preflight calls the module-owned agreement check (#126)");
  assert.match(live, /^launcher_preflight$/m, "the committed launcher must call the no-arg shared preflight");
  assert.match(live, /env_require_launch_credential "\$ENVF" TAILSCALE_AUTHKEY/, "the committed launcher must declare the launcher-scoped TAILSCALE_AUTHKEY gate, store-supplied since #357");
  assert.match(lib, /source bin\/lib\/envcheck\.sh/, "the shared preflight must source the gate module");
  assert.match(lib, /env_check_permissions "\$ENVF"/, "the shared preflight must gate permissions via the module (#126)");
  assert.match(lib, /env_require_forward "\$FWD" GH_TOKEN/, "the shared preflight keeps GH_TOKEN's separate byte-identical refusal, store-shaped (#357)");
  for (const [name, src] of [["template", body], ["committed tui.sh", live], ["launcherlib.sh", lib]]) {
    assert.ok(!src.includes("for k in"), `${name} must not keep the die-on-first key loop (#126: collect-all + separate GH_TOKEN)`);
    assert.ok(!src.includes("grep -q '^GREENPT_API_KEY"), `${name} must not carry the naive grep`);
    assert.ok(!src.includes("has no key"), `${name} must not carry the old warn-only block`);
    assert.ok(!src.includes("env_require_provider_keys"), `${name} must not carry the deleted .env provider gate (#357)`);
  }
});

test("committed bin/afk.sh (the other adapter) also calls the no-arg shared preflight (#357)", () => {
  const src = readFileSync(AFK_SH, "utf8");
  assert.match(src, /^launcher_preflight$/m);
  assert.ok(!src.includes("launcher_preflight "), "the AFK launcher passes no names — the store derives them (#357)");
  assert.match(readFileSync(LAUNCHERLIB, "utf8"), /env_require_forward "\$FWD" GH_TOKEN/);
  assert.ok(!src.includes("for k in"), "no die-on-first key loop in the AFK launcher (#126)");
});

test("#153: stale/missing render stamp refuses the launch before any re-pin or build", () => {
  const stale = sandbox(null);
  try {
    const content = DF.replace(tplSha("Dockerfile.tpl"), "b".repeat(64));
    writeFileSync(join(stale, ".sandcastle", "Dockerfile"), content);
    const r = launch(stale, "tui.sh");
    assert.notEqual(r.status, 0, "stale stamp (foreign template hash): the launch must refuse");
    assert.match(r.stderr, /rendered from an older template/, "stale stamp: the refusal names the drift");
    assert.match(r.stderr, /bin\/init-repo\.sh/, "stale stamp: the refusal carries the remedy");
    assert.deepEqual(npxLog(stale), [], "stale stamp: no build, no runner — the refusal precedes everything");
    assert.equal(readFileSync(join(stale, ".sandcastle", "Dockerfile"), "utf8"), content, "stale stamp: no re-pin happened either");
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }
  const missing = sandbox(null);
  try {
    const content = DF.replace(stamp("Dockerfile.tpl"), "");
    writeFileSync(join(missing, ".sandcastle", "Dockerfile"), content);
    const r = launch(missing, "tui.sh");
    assert.notEqual(r.status, 0, "missing stamp (pre-stamp installer render): the launch must refuse");
    assert.match(r.stderr, /rendered from an older template/, "missing stamp: the refusal names the drift");
    assert.match(r.stderr, /bin\/init-repo\.sh/, "missing stamp: the refusal carries the remedy");
    assert.deepEqual(npxLog(missing), [], "missing stamp: no build, no runner — the refusal precedes everything");
    assert.equal(readFileSync(join(missing, ".sandcastle", "Dockerfile"), "utf8"), content, "missing stamp: no re-pin happened either");
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});
