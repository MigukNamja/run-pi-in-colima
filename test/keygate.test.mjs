import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderableModelsFiles } from "./lib/modelsmodes.mjs";

const TUI_SH = resolve(import.meta.dirname, "..", "bin", "tui.sh");
const ROOT = resolve(import.meta.dirname, "..");
const AFK_SH = resolve(import.meta.dirname, "..", "bin", "afk.sh");
const TPL_TUI_SH = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.sh.tpl");
const ENVCHECK = resolve(import.meta.dirname, "..", "bin", "lib", "envcheck.sh");
const LAUNCHERLIB = resolve(import.meta.dirname, "..", "bin", "lib", "launcherlib.sh");
const HERDRRELEASE = resolve(import.meta.dirname, "..", "bin", "lib", "herdrrelease.sh");
const IMAGEBUILD = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
const PIMIRROR = resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh");
const NODEDEPS = resolve(import.meta.dirname, "..", "bin", "lib", "nodedeps.sh");
const TSNAME = resolve(import.meta.dirname, "..", "bin", "lib", "tsname.sh");
const AFKSYNC = resolve(import.meta.dirname, "..", "bin", "lib", "afksync.sh");
const AFKLOG = resolve(import.meta.dirname, "..", "bin", "lib", "afklog.awk");
const AFKREPORT = resolve(import.meta.dirname, "..", "bin", "lib", "afkreport.sh");
const AFKLOGROTATE = resolve(import.meta.dirname, "..", "bin", "lib", "afklogrotate.sh");
const RUNLOG = resolve(import.meta.dirname, "..", "bin", "lib", "afkrunlog.sh");

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const TUI_MTS = 'import { interactive } from "@ai-hero/sandcastle";\ninteractive({ docker: { imageName: "sandcastle:keygate" } });\n';
const MAIN_MTS = 'const AFK_AGENT = pi("greenpt/glm-5.3-flash:medium");\nrun({ docker: { imageName: "sandcastle:keygate-afk" } });\n';
const tplSha = (tpl) => createHash("sha256").update(readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", tpl))).digest("hex");
const stamp = (tpl) => `# ADR-0010 render stamp: tpl ${tpl} sha256:${tplSha(tpl)} — template changed? run bin/init-repo.sh\n`;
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
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
  },
});

function sandbox(envContent) {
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
  copyFileSync(HERDRRELEASE, join(dir, "bin", "lib", "herdrrelease.sh"));
  copyFileSync(IMAGEBUILD, join(dir, "bin", "lib", "imagebuild.sh"));
  copyFileSync(PIMIRROR, join(dir, "bin", "lib", "pimirror.sh"));
  copyFileSync(NODEDEPS, join(dir, "bin", "lib", "nodedeps.sh"));
  copyFileSync(TSNAME, join(dir, "bin", "lib", "tsname.sh"));
  copyFileSync(AFKSYNC, join(dir, "bin", "lib", "afksync.sh"));
  copyFileSync(AFKLOG, join(dir, "bin", "lib", "afklog.awk"));
  copyFileSync(AFKREPORT, join(dir, "bin", "lib", "afkreport.sh"));
  copyFileSync(AFKLOGROTATE, join(dir, "bin", "lib", "afklogrotate.sh"));
  copyFileSync(RUNLOG, join(dir, "bin", "lib", "afkrunlog.sh"));
  const dockerStub = join(dir, "stub", "docker");
  const npxStub = join(dir, "stub", "npx");
  writeFileSync(dockerStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$DOCKER_LOG"\nexit 0\n');
  writeFileSync(npxStub, '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\nexit 0\n');
  chmodSync(dockerStub, 0o755);
  chmodSync(npxStub, 0o755);
  writeFileSync(join(dir, ".sandcastle", "tui.mts"), TUI_MTS);
  writeFileSync(join(dir, ".sandcastle", "main.mts"), MAIN_MTS);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile"), DF);
  writeFileSync(join(dir, ".sandcastle", "Dockerfile.afk"), DF_AFK);
  writeFileSync(join(dir, ".sandcastle", "entrypoint.sh"), EPI);
  chmodSync(join(dir, ".sandcastle", "entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) {
    copyFileSync(resolve(import.meta.dirname, "..", ".sandcastle", mod), join(dir, ".sandcastle", mod));
  }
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
  if (typeof envContent === "string" && !/^TAILSCALE_AUTHKEY=/m.test(envContent)) {
    envContent += "TAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n";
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
  return spawnSync("bash", [join(dir, "bin", script)], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      HOME: home,
      PATH: `${join(dir, "stub")}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
    },
  });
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
    name: "missing GREENPT_API_KEY",
    env: "GH_TOKEN=ghp_valid_token\n",
    key: "GREENPT_API_KEY", reason: "missing",
  },
  {
    name: "quoted placeholder GREENPT_API_KEY (the bug the naive grep let through)",
    env: 'GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE"\nGH_TOKEN=ghp_valid_token\n',
    key: "GREENPT_API_KEY", reason: "placeholder",
  },
  {
    name: "missing GH_TOKEN",
    env: "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\n",
    key: "GH_TOKEN", reason: "missing",
  },
  {
    name: "padded+quoted placeholder GH_TOKEN",
    env: 'GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=  "PASTE_DEDICATED_GREENPT_KEY_HERE"  \n',
    key: "GH_TOKEN", reason: "placeholder",
  },
];

for (const c of CASES) {
  for (const script of ["afk.sh", "tui.sh"]) {
    test(`refusal matrix / ${c.name} → ${script} refuses, build never invoked`, () => {
      const dir = sandbox(c.env);
      try {
        const r = launch(dir, script);
        assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
        const line = refusalLine(r);
        assert.ok(line, "refusal must go to stderr as an ERROR line");
        assert.ok(line.includes(c.key), `refusal must name the key: ${line}`);
        assert.ok(line.includes(c.reason), `refusal must state the reason (${c.reason}): ${line}`);
        assert.ok(line.includes("unquoted"), `refusal must state the fix: ${line}`);
        assert.ok(line.includes("re-run"), `refusal must state the fix: ${line}`);
        const secret = c.env.match(/ghp_valid_token|sk_valid_key/);
        if (secret) assert.ok(!r.stderr.includes(secret[0]) && !r.stdout.includes(secret[0]), "the value must never be echoed");
        assert.deepEqual(npxLog(dir), [], "the image build must never be invoked on a bad .env");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

for (const c of CASES) {
  test(`refusal text is identical between the AFK and interactive launchers / ${c.name}`, () => {
    const a = sandbox(c.env);
    const t = sandbox(c.env);
    try {
      const la = launch(a, "afk.sh");
      const lt = launch(t, "tui.sh");
      assert.equal(refusalLine(la), refusalLine(lt), "refusal wording must be single-sourced in the module");
      assert.match(refusalLine(la), /ERROR: /, "the module owns the refusal rendering in both launchers");
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(t, { recursive: true, force: true });
    }
  });
}


const MODELS_EMPTY_ZETA = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
  },
});

const MODELS_EMPTY_GREENPT = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
  },
});

const MODELS_SOFT_SHAPES = JSON.stringify({
  providers: {
    greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
    kapitsa: { baseUrl: "https://example.invalid", apiKey: "${KAPITSA_API_KEY}", models: [] },
    tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
    zeta: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    omega: { baseUrl: "https://example.invalid", models: [] },
  },
});

test("#113: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at run start)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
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
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#113: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#113: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash-afk"), sha256(DF_AFK + EPI) + "\n");
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd as before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#124: empty-string apiKey on a third provider refuses BEFORE any build (red: it baked and failed at TUI start)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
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
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#124: empty-string apiKey on an expected provider refuses with the empty-string message, not the three-way drift one", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_EMPTY_GREENPT);
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.match(line, /empty-string apiKey/, `the empty-string classification must win: ${line}`);
    assert.match(line, /greenpt/, "refusal must name the provider");
    assert.ok(!line.includes("declares key refs"), "the three-way drift message must not fire for an empty credential");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#124: keyless sentinel and absent-field providers stay non-fatal — gate passes, runner execs", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    writeFileSync(join(dir, ".sandcastle", "models.json"), MODELS_SOFT_SHAPES);
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), sha256(DF + EPI) + "\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal for the soft shapes (#91: copied verbatim, reported, never fatal)");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd as before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#126: a non-0600 .env refuses the launch at BOTH launchers (was warn-only, #114)", () => {
  for (const script of ["afk.sh", "tui.sh"]) {
    const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    try {
      chmodSync(join(dir, ".sandcastle", ".env"), 0o644);
      const r = launch(dir, script);
      assert.equal(r.status, 1, `${script} must refuse a world-readable .env; stderr: ${r.stderr}`);
      const line = refusalLine(r);
      assert.match(line, /^ERROR: /, `${script}'s refusal comes from the module's rendering`);
      assert.match(line, /is not 0600 — chmod 600/, "the refusal must name the rule and the fix");
      assert.ok(!r.stderr.includes("sk_valid_key") && !r.stdout.includes("sk_valid_key"), "the value must never be echoed");
      assert.deepEqual(npxLog(dir), [], "no build, no run — the refusal is pre-flight");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("#126: the two launchers' 0600 refusals are word-identical (module-owned, cannot drift)", () => {
  const env = "GREENPT_API_KEY=sk_valid_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n";
  const a = sandbox(env);
  const t = sandbox(env);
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


test("#219: missing TAILSCALE_AUTHKEY refuses bin/tui.sh BEFORE any build — value never echoed", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    setEnv(dir, "GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    writeFileSync(join(dir, ".sandcastle", ".image-build-hash"), "stale\n");
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
    const line = refusalLine(r);
    assert.ok(line, "refusal must go to stderr as an ERROR line");
    assert.match(line, /TAILSCALE_AUTHKEY is missing from/);
    assert.match(line, /paste the real key/);
    assert.match(line, /re-run/, "refusal must state the fix");
    const dlog = existsSync(join(dir, "docker.log")) ? readFileSync(join(dir, "docker.log"), "utf8") : "";
    assert.ok(!/^build /m.test(dlog), `the image build must never be invoked on a missing launcher key: ${dlog}`);
    assert.deepEqual(npxLog(dir), [], "the runner must never exec");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#219: the SAME .env launches bin/afk.sh — the key is required by the tui launcher alone (D5)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `afk.sh must launch without TAILSCALE_AUTHKEY: ${r.stderr}`);
    assert.ok(!r.stderr.includes("TAILSCALE_AUTHKEY"), "afk.sh must not mention the tui-scoped key");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd; no refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("valid keys → afk.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "afk.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/main.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("valid keys → tui.sh passes the gate and execs the runner (no build)", () => {
  const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
  try {
    const r = launch(dir, "tui.sh");
    assert.equal(r.status, 0, `expected launch, got rc=${r.status}; stderr: ${r.stderr}`);
    assert.ok(!refusalLine(r), "no refusal on a valid .env");
    assert.deepEqual(npxLog(dir), ["--yes tsx .sandcastle/tui.mts"], "the runner is exec'd; the build is never invoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#126: an absent .env refuses the launch at BOTH launchers with the module's absent-file wording", () => {
  const expected = /missing — copy \.sandcastle\/\.env\.example/;
  for (const script of ["afk.sh", "tui.sh"]) {
    const dir = sandbox(null);
    try {
      const r = launch(dir, script);
      assert.equal(r.status, 1, `${script} must refuse without .env`);
      assert.match(refusalLine(r), expected);
      assert.match(refusalLine(r), /re-run/, "the refusal must state the fix");
      assert.deepEqual(npxLog(dir), [], "no build on a missing .env");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
  for (const models of candidates) {
    const r = spawnSync(
      "bash",
      [
        "-c",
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
        'cmp "$SCRATCH/tui.sh.rendered" bin/tui.sh\n',
        "lockstep", ROOT, models,
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, `live launcher and rendered template diverged (${models}): ${r.stderr}`);
  }
});

test("template + committed launcher: gate module sourced via the shared preflight, every copied key required, naive grep gone", () => {
  const body = templateBody();
  const live = readFileSync(TUI_SH, "utf8");
  const lib = readFileSync(LAUNCHERLIB, "utf8");
  assert.match(body, /launcher_preflight __PROVIDER_KEY_NAMES__/, "the template must hand the rendered names to the shared preflight");
  assert.ok(!body.includes("launcher_preflight GREENPT_API_KEY"), "the template must not hardcode the credential-name list");
  assert.match(lib, /env_require_provider_keys "\$ENVF" "\$@"/, "the shared preflight requires every caller-named key");
  assert.match(lib, /env_assert_key_agreement "\$MODELS" "\$@"/, "the shared preflight calls the module-owned agreement check (#126)");
  assert.match(live, /launcher_preflight GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/, "the committed launcher must carry the rendered names");
  assert.match(live, /env_require_launch_credential "\$ENVF" TAILSCALE_AUTHKEY/, "the committed launcher must declare the launcher-scoped TAILSCALE_AUTHKEY gate, mode-aware (#219 D3; store-supplied in proxy mode since #337)");
  assert.match(lib, /source bin\/lib\/envcheck\.sh/, "the shared preflight must source the gate module");
  assert.match(lib, /env_check_permissions "\$ENVF"/, "the shared preflight must gate permissions via the module (#126)");
  assert.match(lib, /env_require_key "\$ENVF" GH_TOKEN/, "the shared preflight must keep GH_TOKEN's separate byte-identical refusal");
  for (const [name, src] of [["template", body], ["committed tui.sh", live], ["launcherlib.sh", lib]]) {
    assert.ok(!src.includes("for k in"), `${name} must not keep the die-on-first key loop (#126: collect-all + separate GH_TOKEN)`);
    assert.ok(!src.includes("grep -q '^GREENPT_API_KEY"), `${name} must not carry the naive grep`);
    assert.ok(!src.includes("has no key"), `${name} must not carry the old warn-only block`);
  }
});

test("committed bin/afk.sh (the other adapter) also requires every copied key via the module", () => {
  const src = readFileSync(AFK_SH, "utf8");
  assert.match(src, /launcher_preflight GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/);
  assert.match(readFileSync(LAUNCHERLIB, "utf8"), /env_require_key "\$ENVF" GH_TOKEN/);
  assert.ok(!src.includes("for k in"), "no die-on-first key loop in the AFK launcher (#126)");
});

test("ADR-0010: stale/missing render stamp refuses the launch before any re-pin or build", () => {
  for (const [label, content] of [
    ["stale stamp (foreign template hash)", DF.replace(tplSha("Dockerfile.tpl"), "b".repeat(64))],
    ["missing stamp (pre-stamp installer render)", DF.replace(stamp("Dockerfile.tpl"), "")],
  ]) {
    const dir = sandbox("GREENPT_API_KEY=sk_valid_key\nKAPITSA_API_KEY=sk_valid_kapitsa_key\nTENSORX_API_KEY=sk_valid_tensorx_key\nGH_TOKEN=ghp_valid_token\n");
    try {
      writeFileSync(join(dir, ".sandcastle", "Dockerfile"), content);
      const r = launch(dir, "tui.sh");
      assert.notEqual(r.status, 0, `${label}: the launch must refuse`);
      assert.match(r.stderr, /rendered from an older template/, `${label}: the refusal names the drift`);
      assert.match(r.stderr, /bin\/init-repo\.sh/, `${label}: the refusal carries the remedy`);
      assert.deepEqual(npxLog(dir), [], `${label}: no build, no runner — the refusal precedes everything`);
      assert.equal(readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8"), content, `${label}: no re-pin happened either`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
