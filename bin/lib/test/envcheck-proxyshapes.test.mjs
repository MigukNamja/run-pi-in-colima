/**
 * #334: the parser-shape battery (whitespace, CRLF, quote shapes) and the
 * semantic cross-pin that holds the shell matcher's verdicts to the
 * installed parseEnvFile's, shape for shape.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runLib } from "./envcheck-helpers.mjs";

const PARSER_SHAPES_334 = [
  { label: "leading spaces", content: "  GREENPT_API_KEY=\n", expect: "ambient" },
  { label: "leading tab", content: "\tGREENPT_API_KEY=\n", expect: "ambient" },
  { label: "space before =", content: "GREENPT_API_KEY =\n", expect: "ambient" },
  { label: "whitespace-only value", content: "GREENPT_API_KEY=   \n", expect: "ambient" },
  { label: "double-quoted empty", content: 'GREENPT_API_KEY=""\n', expect: "ambient" },
  { label: "single-quoted empty", content: "GREENPT_API_KEY=''\n", expect: "ambient" },
  { label: "CRLF empty line", content: "GREENPT_API_KEY=\r\n", expect: "ambient" },
  { label: "duplicate lines, last wins (valued then empty)", content: "GREENPT_API_KEY=sk-FAKE-first\nGREENPT_API_KEY=\n", expect: "ambient" },
  { label: "CRLF valued", content: "GREENPT_API_KEY=sk-FAKE-valued\r\n", expect: "valued" },
  { label: "padded value", content: "GREENPT_API_KEY=  sk-FAKE-valued  \n", expect: "valued" },
  { label: "quoted value", content: 'GREENPT_API_KEY="sk-FAKE-valued"\n', expect: "valued" },
  { label: "duplicate lines, last wins (empty then valued)", content: "GREENPT_API_KEY=\nGREENPT_API_KEY=sk-FAKE-valued\n", expect: "valued" },
  { label: "value containing =", content: "GREENPT_API_KEY=sk-FAKE-valued==suffix\n", expect: "valued" },
  { label: "escaped double-quoted value", content: 'GREENPT_API_KEY="\\n"\n', expect: "valued" },
  { label: "export prefix is NOT a declaration (the runner's key would be literally 'export GREENPT_API_KEY')", content: "export GREENPT_API_KEY=sk-FAKE-x\n", expect: "pass" },
  { label: "comment lines are skipped", content: "# GREENPT_API_KEY=sk-FAKE-x\n", expect: "pass" },
  { label: "different name sharing the prefix", content: "GREENPT_API_KEY_FALLBACK=sk-FAKE-x\n", expect: "pass" },
  { label: "line without = is skipped", content: "GREENPT_API_KEY without equals\n", expect: "pass" },
];

function makeProxyRefuser(dir) {
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
  return (content) => {
    const f = join(dir, ".env");
    writeFileSync(f, content);
    chmodSync(f, 0o600);
    const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${modelsPath}" GREENPT_API_KEY KAPITSA_API_KEY`);
    rmSync(f, { force: true });
    return r;
  };
}

function shellVerdict334(r) {
  if (r.status === 0) return "pass";
  if (/ambient host shell env/.test(r.stderr)) return "ambient";
  if (/valued:/.test(r.stderr)) return "valued";
  return `unknown refusal shape: ${r.stderr.slice(0, 120)}`;
}

test("#334: the refusal matcher mirrors the runner's parseEnvFile semantics (whitespace, CRLF, quotes, last-wins), and only those", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-shapes-"));
  const refuser = makeProxyRefuser(dir);
  try {
    for (const { label, content, expect } of PARSER_SHAPES_334) {
      const r = refuser(content);
      assert.equal(shellVerdict334(r), expect, `must ${expect === "pass" ? "pass" : `refuse as ${expect}`}: ${label} — got: ${r.stderr.slice(0, 160)}`);
      assert.ok(!r.stderr.includes("sk-FAKE"), `${label}: no value echoed`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: semantic cross-pin — the shell matcher's verdict equals the INSTALLED parseEnvFile's verdict on every shape", async () => {
  const distPath = resolve(import.meta.dirname, "..", "..", "..", "node_modules", "@ai-hero", "sandcastle", "dist", "index.js");
  const dist = readFileSync(distPath, "utf8");
  const m = dist.match(/var parseEnvFile = \(filePath\) => Effect_exports\.gen\(function\* \(\) \{([\s\S]*?)\n\}\);/);
  assert.ok(m, "parseEnvFile source not found in the installed dist — re-derive this cross-pin against the new source (the textual canary alone cannot catch a semantics change)");
  const body = m[1]
    .replace(/^\s*const fs = yield\* FileSystem_exports\.FileSystem;\s*$/m, "")
    .replace(/const content = yield\* fs\.readFileString\(filePath\)\.pipe\(Effect_exports\.catchAll\(\(\) => Effect_exports\.succeed\(null\)\)\);/, "const content = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;");
  assert.ok(body.includes("existsSync(filePath)"), "the Effect-to-fs adaptation did not apply — the dist shape changed; re-derive the cross-pin");
  const adapted = new Function("existsSync", "readFileSync", `"use strict";\nreturn async function* (filePath) {${body}};`)(existsSync, readFileSync);
  const runGen = async (gen) => {
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    return r.value;
  };
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-crosspin-"));
  const refuser = makeProxyRefuser(dir);
  const shapeFiles = PARSER_SHAPES_334.map((s, i) => join(dir, `shape-${i}.env`));
  const writer = ["set -euo pipefail"];
  for (const [i, { content }] of PARSER_SHAPES_334.entries()) {
    if (content === null) writer.push(`rm -f ${JSON.stringify(shapeFiles[i])}`);
    else writer.push(`cat > ${JSON.stringify(shapeFiles[i])} <<'SHAPE_EOF_${i}'\n${content}SHAPE_EOF_${i}\n`);
  }
  const wr = spawnSync("bash", ["-c", writer.join("\n"), "shapes"], { encoding: "utf8" });
  assert.equal(wr.status, 0, wr.stderr);
  try {
    for (const [i, { label, content, expect }] of PARSER_SHAPES_334.entries()) {
      const vars = await runGen(adapted(shapeFiles[i]));
      const distClass = !("GREENPT_API_KEY" in vars) ? "pass" : (vars.GREENPT_API_KEY === "" ? "ambient" : "valued");
      assert.equal(distClass, expect, `the installed parser itself must classify ${label} as ${expect} — the shape list's expectation drifted from the real parser`);
      const shell = shellVerdict334(refuser(content));
      assert.equal(shell, distClass, `shell matcher and installed parser disagree on: ${label} (shell: ${shell}, parser: ${distClass}) — the refusal's 'any line a runner-style parse declares' premise is broken`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
