import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { normText, sha256Hex } from "./lexcore.mjs";
import { maskJs } from "./mask.mjs";
import { hasAssertionToken, helperAsserts, helperCallsIn, resolveDeclaration } from "./helpers.mjs";

export const VETTED_PATH = ".github/scripts/assertions-vetted.json";
export const ALLOWLIST_PATH = ".github/scripts/assertions-allowlist.json";

export function loadTable(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`cannot read ${path}: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${e.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path} must hold a JSON array of entries`);
  return parsed;
}

export function requireFields(entries, path, fields) {
  for (const entry of entries) {
    const missing = fields.find((field) => typeof entry[field] !== "string" || !entry[field]);
    if (missing) {
      throw new Error(`${path}: every entry needs a string ${missing}${missing === "because" ? " — an exemption is named, never silent" : ""}`);
    }
  }
  return entries;
}

export function readHeadFile(head, path) {
  const r = spawnSync("git", ["show", `${head}:${path}`], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git show ${head}:${path} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

function vettedVerifies(entry) {
  const content = readHeadFile("HEAD", entry.file);
  if (sha256Hex(content) !== entry.sha256) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file}'s content changed since vetting (sha256 mismatch) — re-vet the entry in ${VETTED_PATH} or drop it` };
  }
  const masked = maskJs(content);
  const decl = resolveDeclaration(entry.name, masked);
  if (!decl) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file} does not define it as a resolvable function — re-vet the entry in ${VETTED_PATH}` };
  }
  const body = masked.slice(decl.bodyStart, decl.bodyEnd);
  if (hasAssertionToken(body) || helperAsserts(helperCallsIn(body), masked, 1, new Set([decl.declStart]))) {
    return { ok: true, why: `${entry.name} → vetted ${entry.file} asserts` };
  }
  return { ok: false, why: `vetted helper ${entry.name}: no assertion token in its body in ${entry.file} — re-vet the entry in ${VETTED_PATH} or fix the helper` };
}

export function classifyBlock(block, fileText, masked, vetted, allowlist) {
  const span = masked.slice(block.startIdx, block.endIdx);
  if (hasAssertionToken(span)) return { verdict: "direct" };
  const chain = helperAsserts(helperCallsIn(span), masked, 0, new Set());
  if (chain) return { verdict: "helper", chain };
  const calls = helperCallsIn(span);
  let vettedWhy = null;
  for (const name of calls) {
    const entry = vetted.find((v) => v.name === name);
    if (!entry) continue;
    const v = vettedVerifies(entry);
    if (v.ok) return { verdict: "vetted", why: v.why };
    if (!vettedWhy) vettedWhy = v.why;
  }
  if (vettedWhy) return { verdict: "flagged", reason: vettedWhy };
  const hash = sha256Hex(normText(fileText.slice(block.startIdx, block.endIdx)));
  if (allowlist.some((a) => a.hash === hash)) return { verdict: "allowlist" };
  return {
    verdict: "flagged",
    reason: `no assertion token in the block${calls.length ? `; its call(s) ${calls.join(", ")} resolve to no assertion in this file` : ""}`,
  };
}
