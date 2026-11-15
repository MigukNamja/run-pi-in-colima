import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readAllFiles } from "../../test/lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const INTERFACE_SECTION = "## Interface";
const REPLY_HELPER_CALL = /(^|[^\w$])((?:reject|refuse|errorFrame)[A-Za-z0-9_$]*)\s*\(/g;
const REPLY_HELPER_CODE_ARG = { errorFrameLine: 1, rejectWith: 2, rejectAndClose: 2, refuseHeld: 1 };
const REPLY_HELPER_SHAPES = "errorFrameLine, rejectWith, rejectAndClose, refuseHeld";
const REFUSAL_KIND = /\bkind:\s*"([^"]+)"/g;
const LOUD = "extend the derivation, because ADR-0031 rules loud failure over silent skipping";
const CODE_DEMAND_RATIONALE =
  "the demand is one-directional (source → README): the section may still name a code the source no longer emits, and may not stay silent about one it does (ADR-0031)";
const KIND_DEMAND_RATIONALE =
  "the demand is one-directional (source → README): the section may still name a kind the source no longer emits, and may not stay silent about one it does (ADR-0031)";

function skipStringLiteral(text, i) {
  const quote = text[i];
  i += 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i += 1;
  }
  return text.length;
}

const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const QUOTES = new Set(['"', "'", "`"]);

function charClass(ch) {
  if (QUOTES.has(ch)) return "quote";
  if (OPENERS.has(ch)) return "open";
  if (CLOSERS.has(ch)) return "close";
  return null;
}

function callArguments(text, openParen) {
  const args = [];
  let depth = 0;
  let argStart = openParen + 1;
  for (let i = openParen; i < text.length; i++) {
    const ch = text[i];
    const kind = charClass(ch);
    if (kind === "quote") {
      i = skipStringLiteral(text, i) - 1;
      continue;
    }
    if (kind === "open") depth += 1;
    if (kind === "close") {
      depth -= 1;
      if (depth === 0) {
        args.push(text.slice(argStart, i));
        return args;
      }
    }
    if (ch === "," && depth === 1) {
      args.push(text.slice(argStart, i));
      argStart = i + 1;
    }
  }
  return null;
}

function classifyCodeArgument(raw) {
  const arg = raw.trim();
  const quoted = arg.match(/^"([^"]*)"$/) ?? arg.match(/^'([^']*)'$/);
  if (quoted) return { code: quoted[1] };
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(arg)) return { forwarded: true };
  return null;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function deriveErrorFrameCodes(files) {
  const entries = [];
  for (const path of Object.keys(files).filter((p) => /^herdr\/src\/[^/]+\.mjs$/.test(p)).sort()) {
    const text = files[path];
    for (const m of text.matchAll(REPLY_HELPER_CALL)) {
      const name = m[2];
      const where = `line ${lineOf(text, m.index)} of ${path}`;
      const codeIndex = REPLY_HELPER_CODE_ARG[name];
      assert.ok(
        codeIndex !== undefined,
        `cannot classify the reply-helper call to "${name}" at ${where} — it matches no derived reply-helper shape (${REPLY_HELPER_SHAPES}); ${LOUD}`,
      );
      const openParen = text.indexOf("(", m.index + m[1].length + name.length);
      const args = callArguments(text, openParen);
      assert.ok(
        args !== null,
        `cannot read the argument list of the reply-helper call to "${name}" at ${where} — ${LOUD}`,
      );
      const classified = classifyCodeArgument(args[codeIndex] ?? "");
      assert.ok(
        classified !== null,
        `cannot read a code argument at position ${codeIndex} of the reply-helper call to "${name}" at ${where} (got "${(args[codeIndex] ?? "").trim()}") — ${LOUD}`,
      );
      if (classified.code !== undefined) {
        entries.push({ name: classified.code, file: path, line: lineOf(text, m.index), via: `"${name}" call site` });
      }
    }
  }
  return entries;
}

function deriveRefusalKinds(files) {
  const entries = [];
  for (const path of Object.keys(files).filter((p) => /^afk-run\/src\/[^/]+\.mjs$/.test(p)).sort()) {
    const text = files[path];
    for (const m of text.matchAll(REFUSAL_KIND)) {
      entries.push({ name: m[1], file: path, line: lineOf(text, m.index), via: `kind: "${m[1]}" literal` });
    }
  }
  return entries;
}

function interfaceSectionOf(readmeText, folder) {
  const start = readmeText.search(/^## Interface$/m);
  assert.ok(start !== -1, `${folder}/README.md has no ${INTERFACE_SECTION} section (ADR-0031)`);
  const next = readmeText.indexOf("\n## ", start + 1);
  return readmeText.slice(start, next === -1 ? undefined : next);
}

function assertInterfaceNames(folder, sectionText, entries, rationale) {
  for (const entry of entries) {
    assert.ok(
      sectionText.includes(entry.name),
      `${folder}/README.md's ${INTERFACE_SECTION} section does not name "${entry.name}" — derived from ${entry.file}: the ${entry.via} at line ${entry.line} of ${entry.file}. ${rationale}`,
    );
  }
}

function folderSources(folder) {
  const files = {};
  const dir = join(ROOT, folder, "src");
  const names = readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort();
  const sources = readAllFiles(ROOT, names.map((f) => `${folder}/src/${f}`));
  for (const f of names) files[`${folder}/src/${f}`] = sources.get(`${folder}/src/${f}`).toString("utf8");
  return files;
}

test("herdr's Interface section names every error-frame code the broker emits — derived from every reply-helper call site in herdr/src/*.mjs, however many modules the broker is split into", () => {
  const files = folderSources("herdr");
  const entries = deriveErrorFrameCodes(files);
  assert.ok(
    entries.length >= 1,
    `the reply-helper scan derived zero error-frame codes from ${Object.keys(files).join(", ") || "(no herdr/src/*.mjs files)"} — the helpers moved or were renamed and the scan rotted; extend the derivation, never silently derive nothing (ADR-0031)`,
  );
  const section = interfaceSectionOf(readFileSync(join(ROOT, "herdr", "README.md"), "utf8"), "herdr");
  assertInterfaceNames("herdr", section, entries, CODE_DEMAND_RATIONALE);
});

test("afk-run's Interface section names every refusal kind the loop classifies — every kind: literal in afk-run/src/*.mjs, the seven mergeBlockedLabel kinds plus unknown", () => {
  const files = folderSources("afk-run");
  const entries = deriveRefusalKinds(files);
  assert.ok(
    entries.length >= 1,
    `the refusal-kind scan derived zero kinds from ${Object.keys(files).join(", ") || "(no afk-run/src/*.mjs files)"} — the classification moved or the scan rotted; extend the derivation, never silently derive nothing (ADR-0031)`,
  );
  const section = interfaceSectionOf(readFileSync(join(ROOT, "afk-run", "README.md"), "utf8"), "afk-run");
  assertInterfaceNames("afk-run", section, entries, KIND_DEMAND_RATIONALE);
});

test("fixture: a README that omits one emitted error-frame code fails naming the code, its module file and its call-site line", () => {
  const files = {
    "herdr/src/herdr-broker-fake.mjs": [
      "import { errorFrameLine } from \"./herdr-broker-wire.mjs\";",
      "export function emit(client, id) {",
      "  client.write(errorFrameLine(id, \"paused\", \"held report not forwarded\"));",
      "  client.write(errorFrameLine(id, \"superseded\", \"displaced by a newer report\"));",
      "}",
    ].join("\n"),
    "herdr/README.md": `${INTERFACE_SECTION}\n\nRelays \`paused\`.\n`,
  };
  const entries = deriveErrorFrameCodes(files);
  assert.deepEqual(entries.map((e) => e.name).sort(), ["paused", "superseded"]);
  assert.throws(
    () => assertInterfaceNames("herdr", interfaceSectionOf(files["herdr/README.md"], "herdr"), entries, CODE_DEMAND_RATIONALE),
    /does not name "superseded" — derived from herdr\/src\/herdr-broker-fake\.mjs: the "errorFrameLine" call site at line 4 of herdr\/src\/herdr-broker-fake\.mjs/,
  );
});

test("fixture: a new reply-helper call shape fails with the extend-the-derivation message, never a silent skip", () => {
  const files = {
    "herdr/src/herdr-broker-fake.mjs": [
      "export function gate(ctx, client, id) {",
      "  ctx.rejectNested(client, \"brand_new\");",
      "}",
    ].join("\n"),
    "herdr/README.md": `${INTERFACE_SECTION}\n\nRelays \`brand_new\`.\n`,
  };
  assert.throws(
    () => deriveErrorFrameCodes(files),
    /cannot classify the reply-helper call to "rejectNested"[\s\S]*extend the derivation/,
  );
});

test("fixture: the demand is one-directional — a README naming more codes than the source emits passes", () => {
  const files = {
    "herdr/src/herdr-broker-fake.mjs": [
      "import { errorFrameLine } from \"./herdr-broker-wire.mjs\";",
      "export function emit(client, id) {",
      "  client.write(errorFrameLine(id, \"paused\", \"held report not forwarded\"));",
      "}",
    ].join("\n"),
    "herdr/README.md": `${INTERFACE_SECTION}\n\nRelays \`paused\` and the retired \`method_not_allowed\`.\n`,
  };
  const entries = deriveErrorFrameCodes(files);
  assert.deepEqual(entries.map((e) => e.name), ["paused"]);
  assert.doesNotThrow(() =>
    assertInterfaceNames("herdr", interfaceSectionOf(files["herdr/README.md"], "herdr"), entries, CODE_DEMAND_RATIONALE),
  );
});

test("fixture: a known helper forwarding a code variable — the rejectWith/refuseHeld definition plumbing — is a pass-through, not an unclassifiable shape", () => {
  const files = {
    "herdr/src/herdr-broker-fake.mjs": [
      "export function attach(ctx) {",
      "  ctx.rejectWith = (client, reqId, code, message) => {",
      "    client.write(errorFrameLine(reqId, code, message));",
      "  };",
      "  ctx.refuseHeld = (h, code, message) => ctx.rejectWith(h.client, h.req?.id, code, message);",
      "}",
    ].join("\n"),
    "herdr/README.md": `${INTERFACE_SECTION}\n\nNames nothing.\n`,
  };
  assert.deepEqual(deriveErrorFrameCodes(files), []);
});

test("fixture: a refusal kind dropped from the README fails naming the kind, its module file and its kind line; extra named kinds pass", () => {
  const files = {
    "afk-run/src/afkfake.mjs": "const a = { kind: \"non-ff\" };\nconst b = { kind: \"suite\" };\n",
    "afk-run/README.md": `${INTERFACE_SECTION}\n\nLabels \`non-ff\`.\n`,
  };
  const entries = deriveRefusalKinds(files);
  assert.deepEqual(entries.map((e) => e.name).sort(), ["non-ff", "suite"]);
  assert.throws(
    () => assertInterfaceNames("afk-run", interfaceSectionOf(files["afk-run/README.md"], "afk-run"), entries, KIND_DEMAND_RATIONALE),
    /does not name "suite" — derived from afk-run\/src\/afkfake\.mjs: the kind: "suite" literal at line 2 of afk-run\/src\/afkfake\.mjs/,
  );
  assert.doesNotThrow(() =>
    assertInterfaceNames(
      "afk-run",
      `${INTERFACE_SECTION}\n\nLabels \`non-ff\`, \`suite\` and the retired \`hook\`.\n`,
      entries,
      KIND_DEMAND_RATIONALE,
    ),
  );
});
