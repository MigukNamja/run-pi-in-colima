import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { normText, sha256Hex } from "./lexcore.mjs";
import { maskJs } from "./mask.mjs";
import { hasAssertionToken, helperAsserts, helperCallsIn, resolveDeclaration } from "./helpers.mjs";

export const VETTED_PATH = ".github/scripts/assertions-vetted.json";
export const ALLOWLIST_PATH = ".github/scripts/assertions-allowlist.json";

function tableFile(root, path) {
  assert(typeof root === "string" && root !== "", `loadTable reads the ${path} table under ${JSON.stringify(root)}, and an empty root reads it out of the directory this process happens to sit in, which may be another checkout`);
  assert(typeof path === "string" && path !== "", `loadTable reads ${JSON.stringify(path)}, and an empty path is the root itself, not an empty table`);
  const file = resolve(root, path);
  assert(file === `${root}/${path}` && !isAbsolute(path), `loadTable reads the ${path} table out of the tree it judges at ${root}, and ${file} is not inside it — an absolute or ../ path would make the assertion floor judge a table this tree never declared`);
  assert(typeof file === "string" && file !== "", `tableFile resolved ${path} against ${root} into ${JSON.stringify(file)}, and an empty path would be read as the root directory`);
  return file;
}

export function loadTable(root, path) {
  let raw;
  try {
    raw = readFileSync(tableFile(root, path), "utf8");
  } catch (e) {
    throw new Error(`cannot read ${path}: ${e.message}`);
  }
  assert(raw.trim() !== "", `${path} is empty on disk; an empty file is not an empty table — the gate would refuse the run for a parse error that does not name the file it cannot read`);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${e.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path} must hold a JSON array of entries`);
  assert(parsed.every((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry)), `${path} holds ${parsed.filter((entry) => entry === null || typeof entry !== "object" || Array.isArray(entry)).length} entry that ${parsed.length === 1 ? "is not an object" : "are not objects"}; requireFields reads every entry's named fields off it, so a scalar entry refuses the whole table with a message about a field it never had`);
  return parsed;
}

export function requireFields(entries, path, fields) {
  assert(Array.isArray(entries) && Array.isArray(fields) && fields.length > 0, `requireFields checks every entry of ${path} against ${JSON.stringify(fields)}; a caller that asks for no fields vets nothing, and the table would pass unread`);
  assert(fields.every((field) => typeof field === "string" && field !== ""), `${path} is checked for the fields ${JSON.stringify(fields)}; an empty field name is one no table entry carries, so every entry would be refused`);
  for (const entry of entries) {
    const missing = fields.find((field) => typeof entry[field] !== "string" || !entry[field]);
    if (missing) {
      throw new Error(`${path}: every entry needs a string ${missing}${missing === "because" ? " — an exemption is named, never silent" : ""}`);
    }
  }
  return entries;
}

export function readHeadFile(head, path) {
  assert(head !== "" && !head.includes(":") && path !== "", `readHeadFile reads ${JSON.stringify(head)}:${JSON.stringify(path)}; an empty half of that spec is a different git object — :path alone reads the index — and a revision that carries its own colon is ambiguous`);
  const r = spawnSync("git", ["show", `${head}:${path}`], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git show ${head}:${path} failed: ${r.stderr.trim()}`);
  assert(typeof r.stdout === "string", `git show ${head}:${path} exited 0 with ${typeof r.stdout} in hand; vettedVerifies hashes this text and compares it with the vetted entry's sha256, and a non-string would never match a pin`);
  return r.stdout;
}

function vettedVerifies(entry) {
  assert(typeof entry?.file === "string" && typeof entry?.name === "string" && typeof entry?.sha256 === "string", `vettedVerifies re-reads ${JSON.stringify(entry?.file)} and compares it against ${JSON.stringify(entry?.sha256)}; those three fields are the pin, and a missing one compares against undefined and always reports a content change that is not one`);
  const content = readHeadFile("HEAD", entry.file);
  if (sha256Hex(content) !== entry.sha256) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file}'s content changed since vetting (sha256 mismatch) — re-vet the entry in ${VETTED_PATH} or drop it` };
  }
  const masked = maskJs(content);
  const decl = resolveDeclaration(entry.name, masked);
  if (!decl) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file} does not define it as a resolvable function — re-vet the entry in ${VETTED_PATH}` };
  }
  assert(decl.bodyEnd > decl.bodyStart && decl.bodyEnd <= masked.length, `the declaration of ${entry.name} in ${entry.file} resolves to a body from ${decl.bodyStart} to ${decl.bodyEnd} of a ${masked.length}-character mask; hasAssertionToken reads that slice, and a range outside it is empty, which reports a helper that asserts as one that does not`);
  const body = masked.slice(decl.bodyStart, decl.bodyEnd);
  if (hasAssertionToken(body) || helperAsserts(helperCallsIn(body), masked, 1, new Set([decl.declStart]))) {
    return { ok: true, why: `${entry.name} → vetted ${entry.file} asserts` };
  }
  return { ok: false, why: `vetted helper ${entry.name}: no assertion token in its body in ${entry.file} — re-vet the entry in ${VETTED_PATH} or fix the helper` };
}

export function classifyBlock(block, source, vetted, allowlist) {
  const { fileText, masked } = source;
  assert(block.startIdx <= block.endIdx, `the block spans [${block.startIdx}..${block.endIdx}), which runs backwards; masked.slice reads an empty span from a reversed range, and an empty span carries no assertion token — a refusal the author did not earn`);
  assert(block.endIdx <= masked.length, `the block ends at ${block.endIdx} of a ${masked.length}-character mask; slice truncates a range past the end, so a block that runs off the mask is judged on a shorter span than the one the diff touched`);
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
