/**
 * Dockerfetch family kit — the Dockerfile text machinery.
 *
 * `renderDockerfile` renders both Dockerfiles through the real render path
 * (bin/lib/slice/render.sh + imagebuild.sh + seamcontract.sh); the extract helpers
 * cut the ghfetch helper and the RUN steps out of the rendered text, and the
 * specialize helpers rewrite a fragment's stage paths and digest pins so a
 * suite can execute it against the stubbed network.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const TPL_DIR = join(repoRoot, "bin", "lib", "slice", "tpl");
const TPL = join(TPL_DIR, "Dockerfile.tpl");
const TPL_AFK = join(TPL_DIR, "Dockerfile.afk.tpl");
const HELPER_TPL = join(TPL_DIR, "ghfetch.sh.tpl");
const RENDER = join(repoRoot, "bin", "lib", "slice", "render.sh");
const IMAGEBUILD = join(repoRoot, "bin", "lib", "image", "imagebuild.sh");
const SEAM = join(repoRoot, "bin", "lib", "seamcontract.sh");
export const GITLEAKS_VERSION = "8.30.1";

const FD_PIN_AARCH64 = "d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4";
const FD_PIN_X86_64 = "761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7";
const GL_PIN_AARCH64 = "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080";
const GL_PIN_X86_64 = "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb";
const GHFETCH_REDIRECT = '> /usr/local/bin/ghfetch; \\';

function renderDockerfile(tpl) {
  const dir = mkdtempSync(join(tmpdir(), "dockerfetch-render-"));
  const dst = join(dir, "Dockerfile");
  try {
    const r = spawnSync("bash", ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(RENDER)}`,
      `source ${JSON.stringify(IMAGEBUILD)}`,
      `source ${JSON.stringify(SEAM)}`,
      `render_template ${JSON.stringify(dst)} ${JSON.stringify(tpl)}  "GITLEAKS_RUN=$(cat ${JSON.stringify(join(TPL_DIR, "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "piwork.sh.tpl"))})" "NPM_EXTENSIONS=\\"synthetic-pkg@1.0.0\\" " "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "PROVIDER_KEY_NAMES=GREENPT_API_KEY" "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values)`,
    ].join("\n")], { encoding: "utf8" });
    assert.equal(r.status, 0, `render of ${tpl} failed: ${r.stderr}`);
    return readFileSync(dst, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const renderedTui = () => renderDockerfile(TPL);
export const renderedAfk = () => renderDockerfile(TPL_AFK);

export function extractHelper() {
  return readFileSync(HELPER_TPL, "utf8");
}

export function bakedHelper(text) {
  const lines = text.split("\n");
  const anchor = lines.findIndex((l) => l.includes(GHFETCH_REDIRECT));
  assert.ok(anchor !== -1, "the ghfetch printf redirect is missing from the rendered Dockerfile");
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].trim() === "printf '%s\\n' \\") { start = i; break; }
    if (lines[i].startsWith("RUN ")) break;
  }
  assert.ok(start !== -1 && start < anchor, "the ghfetch printf block must sit inside its RUN step");
  const args = [];
  for (const raw of lines.slice(start + 1, anchor)) {
    const s = raw.trim();
    assert.ok(s.endsWith(" \\"), `printf arg line lacks its continuation: ${raw}`);
    const tok = s.slice(0, -1).trim();
    assert.ok(tok.startsWith("'") && tok.endsWith("'"), `printf arg is not a single-quoted token: ${raw}`);
    assert.ok(!tok.slice(1, -1).includes("'"), `token carries an inner single quote — the helper must stay single-quote free: ${raw}`);
    args.push(tok.slice(1, -1));
  }
  return args.join("\n") + "\n";
}

function stepStartingAt(lines, anchor) {
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].startsWith("RUN ")) { start = i; break; }
  }
  assert.ok(start !== -1 && start < anchor, "the fragment must live inside a RUN step");
  let end = start;
  while (end + 1 < lines.length && lines[end].endsWith(" \\")) end++;
  return lines.slice(start, end + 1).map((l) => (l.startsWith("RUN ") ? l.slice(4) : l)).join("\n");
}

export function extractStep() {
  const lines = renderedTui().split("\n");
  const anchor = lines.findIndex((l) => l.includes("FD_SHA256="));
  assert.ok(anchor !== -1, "the tool-baking step (FD_SHA256 pins) is missing from Dockerfile.tpl");
  return stepStartingAt(lines, anchor);
}

export function extractGitleaksStep(text = renderedTui()) {
  const lines = text.split("\n");
  const anchor = lines.findIndex((l) => l.includes(`GL_VERSION=${GITLEAKS_VERSION}`));
  assert.ok(anchor !== -1, "the gitleaks step (GL_VERSION pin) is missing from the Dockerfile");
  return stepStartingAt(lines, anchor);
}

export function specializeStep(stage, { fdPin = null } = {}) {
  let frag = extractStep();
  frag = frag.replace("BIN=/home/agent/.pi/agent/bin", () => `BIN=${join(stage, "bin")}`);
  frag = frag.replace("STAGE=/tmp", () => `STAGE=${stage}`);
  frag = frag.replaceAll("/usr/local/bin/", () => `${join(stage, "bin")}/`);
  if (fdPin) {
    frag = frag.replace(FD_PIN_AARCH64, () => fdPin).replace(FD_PIN_X86_64, () => fdPin);
  }
  return `mkdir -p ${JSON.stringify(join(stage, "bin"))}\n${frag}`;
}

export function specializeGitleaks(stage, { pin = null, text = renderedTui() } = {}) {
  let frag = extractGitleaksStep(text);
  frag = frag.replaceAll("/tmp/", () => `${join(stage, "tmp")}/`);
  frag = frag.replaceAll("-C /tmp ", () => `-C ${join(stage, "tmp")} `);
  frag = frag.replaceAll("/usr/local/bin/", () => `${join(stage, "bin")}/`);
  if (pin) {
    frag = frag.replace(GL_PIN_AARCH64, () => pin).replace(GL_PIN_X86_64, () => pin);
  }
  return `mkdir -p ${JSON.stringify(join(stage, "bin"))} ${JSON.stringify(join(stage, "tmp"))}\n${frag}`;
}
