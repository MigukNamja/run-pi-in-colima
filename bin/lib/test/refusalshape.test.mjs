import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { buildCtxFromRepo, glossaryHas, README_HEADING, TEETH, traceAll, traceSite } from "../../../harness/lib/doctrace.mjs";
import { buildVarMap } from "../../../harness/lib/docshellparse.mjs";

const R = (p) => resolve(import.meta.dirname, "..", "..", "..", p);

const SENT_VALUES = new Map([...buildVarMap([{ file: "bin/lib/launcherlib.sh", src: readFileSync(R("bin/lib/launcherlib.sh"), "utf8") }])].filter(([n]) => n.startsWith("SENT_")).map(([n, e]) => [n, e[0].rhs]));
const expandSents = (text) => text.replace(/\$\{?(SENT_[A-Z0-9_]+)\}?/g, (m, name) => { if (!SENT_VALUES.has(name)) throw new Error(`${name} is quoted in a refusal site but defined nowhere — the remedy constants live once in bin/lib/launcherlib.sh`); return SENT_VALUES.get(name); });

const CTX = buildCtxFromRepo(resolve(import.meta.dirname, "..", "..", ".."), [
  "bin/lib/slice/tpl/tui.sh.tpl",
  "bin/lib/slice/tpl/afk.sh.tpl",
  "bin/lib/keygate.sh",
  "bin/lib/launcherlib.sh",
]);

const FAMILIES = [
  { name: "bin/tui.sh preflight ERROR", file: "bin/tui.sh", idioms: ["error"], tier: 1, min: 3 },
  { name: "bin/afk.sh preflight die", file: "bin/afk.sh", idioms: ["die"], tier: 1, min: 6 },
  { name: "launcherlib.sh launcher_die", file: "bin/lib/launcherlib.sh", idioms: ["launcherdie"], tier: 1, min: 19 },
  { name: "keygate.sh die", file: "bin/lib/keygate.sh", idioms: ["die"], tier: 2, min: 7 },
  { name: "interactivebuild.sh die", file: "bin/lib/image/interactivebuild.sh", idioms: ["die"], tier: 2, min: 4 },
  { name: "clean.sh die", file: "bin/lib/clean.sh", idioms: ["die"], tier: 2, min: 2 },
  { name: "shipmanifestlib generated.sh die", file: "bin/lib/slice/shipmanifestlib/generated.sh", idioms: ["die"], tier: 1, min: 8 },
  { name: "launchers.sh die", file: "bin/lib/launchers.sh", idioms: ["die"], tier: 1, min: 2 },
  { name: "init-repo.sh gate refusals", file: "bin/init-repo.sh", idioms: ["die", "error"], tier: 1, min: 16 },
  { name: "initrepolib context die", file: "bin/lib/initrepolib/context.sh", idioms: ["die"], tier: 1, min: 1 },
  { name: "afksync.sh preflight die", file: "bin/lib/afksync.sh", idioms: ["die"], tier: 1, min: 5 },
];

const T1_PREFIXES = {
  "bin/lib/keygate.sh": ["jq not found", "node not found", "Host pi config not found", "provider parse failed", "No providers in"],
  "bin/lib/clean.sh": ["cannot enter", "--clean without a TTY"],
  "bin/lib/image/interactivebuild.sh": ["image hash compute failed", "mktemp failed"],
};

const stripComments = (src) => src.replace(/^[ \t]*#.*$/gm, "");

function quotedDepthStep(depth, c) {
  if (c === "(" || c === "{") return depth + 1;
  if (c === ")" || c === "}") return depth - 1;
  return depth;
}

function opensSubstitution(src, i) {
  return src[i] === "$" && (src[i + 1] === "(" || src[i + 1] === "{");
}

function closeQuote(src, start) {
  let depth = 0;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (depth > 0) {
      depth = quotedDepthStep(depth, c);
      continue;
    }
    if (opensSubstitution(src, i)) { depth++; i++; continue; }
    if (c === '"') return i;
  }
  return src.length;
}

function extractSites(src, idioms) {
  const sites = [];
  if (idioms.includes("die")) {
    for (const m of src.matchAll(/\bdie\s+"/g)) {
      const q = m.index + m[0].length - 1;
      sites.push({ line: src.slice(0, m.index).split("\n").length, text: src.slice(q + 1, closeQuote(src, q)) });
    }
  }
  if (idioms.includes("error")) {
    for (const m of src.matchAll(/"ERROR:\s?/g)) {
      sites.push({ line: src.slice(0, m.index).split("\n").length, text: src.slice(m.index + 1, closeQuote(src, m.index)) });
    }
  }
  if (idioms.includes("launcherdie")) {
    for (const m of src.matchAll(/\blauncher_die\s+"/g)) {
      const q = m.index + m[0].length - 1;
      sites.push({ line: src.slice(0, m.index).split("\n").length, text: src.slice(q + 1, closeQuote(src, q)) });
    }
  }
  return sites.sort((a, b) => a.line - b.line);
}

const VERB = /\b(?:re-?run|run(?!'s)|install|start|commit|stash|checkout|remove|rename|inspect|report|finish|create|restore|resolve|fix|delete|pull|clone|pass|add|export|check)\b/i;
const CMD = /(?:docker run|docker info|colima start|brew install|git (?:pull|clone|checkout|merge|add|commit|stash|branch|rev-parse)|npm (?:install|run|ci)|npx |\.\/bin\/|bin\/[a-z][\w.-]*\.sh\b|bin\/(?:init-repo|afk|tui|clean)\b|https?:\/\/)/i;
const hasAction = (t) => VERB.test(t) || CMD.test(t);

const hasSteps = (t) => /steps?:|step \d|^\s*\d+[.)]\s|no known fix/im.test(t);

const EVID = /evidence|preserved|kept at|captured|saved (?:at|to)|paste\b|printed above|output above|see (?:the )?(?:output|error|log)|\.sandcastle|models\.json|settings\.json|\.env\b/i;
const INLINE_INSPECT = /—\s*\$|:\s*\$\(/;
const hasEvidence = (t) => EVID.test(t) || INLINE_INSPECT.test(t);

function tierFor(family, text) {
  for (const p of T1_PREFIXES[family.file] ?? []) {
    if (text.startsWith(p)) return 1;
  }
  return family.tier;
}

function violationsFor(family) {
  const src = stripComments(readFileSync(R(family.file), "utf8"));
  const sites = extractSites(src, family.idioms);
  const bad = [];
  for (const s of sites.map((x) => ({ ...x, text: expandSents(x.text) }))) {
    const missing = [];
    if (!hasAction(s.text)) missing.push("next action");
    if (tierFor(family, s.text) === 2) {
      if (!hasSteps(s.text)) missing.push("steps");
      if (!hasEvidence(s.text)) missing.push("evidence");
    }
    if (missing.length) bad.push(`${family.file}:${s.line} — missing ${missing.join(" + ")}: ${s.text.slice(0, 90).replace(/\n/g, " ⏎ ")}…`);
  }
  return { sites, bad };
}

for (const family of FAMILIES) {
  test(`#166+#168 ${family.name}: every refusal carries its tier's recovery shape and every named target resolves`, () => {
    const { sites, bad } = violationsFor(family);
    assert.ok(sites.length >= family.min, `under-extraction guard: ${family.file} yielded ${sites.length} sites, floor is ${family.min} — fix the extractor, do not lower the floor`);
    assert.deepEqual(bad, [], `tier violations (remediation adds only the missing part — verdicts are not reworded):\n  ${bad.join("\n  ")}`);
    const dangling = sites.flatMap((s) =>
      traceSite(s.text, CTX).targets.filter((t) => !t.ok).map((t) => `${family.file}:${s.line} — ${t.kind} '${t.token}': ${t.how}`),
    );
    assert.deepEqual(dangling, [], `#168 dangling doc pointers in ${family.file} (re-point the refusal or waive on the ticket — never mint a doc section):\n  ${dangling.join("\n  ")}`);
  });
}

test("#166 detector teeth: the known tui/afk docker-line drift is detectable", () => {
  assert.equal(hasAction("docker CLI not found — is colima installed?"), false, "a bare question is not a next action — if this passes, the verb/command lists have gone blind");
  assert.equal(hasAction("docker CLI not found — is colima installed? (brew install colima docker && colima start)"), true, "the afk twin's text is the conformant shape");
});

test("#166 known residual (tracked, not silenced): a bare path mention reads as an action", () => {
  assert.equal(hasAction("template render failed: bin/tui.sh (tpl missing or corrupt?)"), true, "KNOWN RESIDUAL — the detector admits this blind class; see the PR #176 record and launchers.sh:71");
});

test("#166 tier data guard: overrides narrow to Tier 1, never widen a one-liner out of a Tier-2 family's stricter sites", () => {
  const keygate = FAMILIES.find((f) => f.file === "bin/lib/keygate.sh");
  assert.equal(tierFor(keygate, "models.json credential violations — anything"), 2, "unlisted prefixes keep the family tier");
  assert.equal(tierFor(keygate, "node not found — anything"), 1, "listed prefixes demote to Tier 1");
  for (const p of T1_PREFIXES["bin/lib/keygate.sh"]) {
    assert.ok(!/^models\.json credential|^Model reference|^Extension smoke|^Entrypoint|^pi config dir/.test(p), `override prefix '${p}' must never shadow a Tier-2 site`);
  }
});

test("#166 exemplar control: afksync_guide's live output carries all four Tier-2 parts (#263: in the LOG — the console keeps the 1-line header)", () => {
  const lib = R("bin/lib/afksync.sh");
  const logf = join(mkdtempSync(join(tmpdir(), "refusalshape-")), "afk.log");
  const r = spawnSync("bash", ["-c", 'die() { exit 9; }; source "$1"; afksync_guide "sandcastle/20261021-120510-f63f43" 0 "$2"', "bash", lib, logf], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /The AFK run's sync back onto main failed; your work is safe/);
  assert.ok(!r.stderr.includes("Preserved branch:"), "the guide body is log-only under #263");
  const out = readFileSync(logf, "utf8");
  assert.ok(hasSteps(out), `no steps in:\n${out}`);
  assert.ok(hasEvidence(out), `no evidence in:\n${out}`);
  assert.ok(hasAction(out), `no next action in:\n${out}`);
});


const ANCHOR_SCAN_FILES = [
  ...FAMILIES.map((f) => f.file),
  "bin/lib/modelsfile.sh",
];

function anchorInfoSites() {
  const sites = [];
  for (const file of ANCHOR_SCAN_FILES) {
    const src = stripComments(readFileSync(R(file), "utf8"));
    for (const m of src.matchAll(/\binfo\s+"/g)) {
      const q = m.index + m[0].length - 1;
      const text = src.slice(q + 1, closeQuote(src, q));
      if (/README(?:'s|,)\s/.test(text)) {
        sites.push({ file, line: src.slice(0, m.index).split("\n").length, text });
      }
    }
  }
  return sites;
}

function tracePopulation() {
  const refusal = FAMILIES.flatMap((family) =>
    violationsFor(family).sites.map((s) => ({ file: family.file, line: s.line, text: s.text })),
  );
  return [...refusal, ...anchorInfoSites()];
}

test("#168 trace population: 70 refusal sites + 2 README-anchor info lines, and every target resolves", () => {
  const population = tracePopulation();
  assert.equal(population.length, 91, "population frozen at this re-freeze — keygate's no-default-model die (+1, 90 -> 91: the key gate derives the default model from the host settings.json and refuses when none is derivable) — over the #2284 re-freeze — the launch skeleton's source guards now refuse through the shared launcher_session_missing helper in bin/lib/launchersession.sh: bin/afk.sh's seven die guards and bin/tui.sh's three ERROR guards (launcherlib, herdrrelease, launcherprelude) left the per-launcher families through the shared helper — tui's verdicts guard stays inline under the #2069 ruling, and the new session-module guard is an ERROR site in tui (a printf, not a die, in afk) — afk 13 -> 6, tui 7 -> 5, 99 -> 90 — over the #2205 re-freeze (the AFK launcher's source guard for the post-run phase module adds one die — afk 11 -> 12) over the #2069 re-freeze — the launchers and the installer stop inventing die and source bin/lib/verdicts.sh, and bin/tui.sh and bin/init-repo.sh each gain the source guard their existing preamble guards already have: +2 sites, 96 -> 98; over the #1332 image re-freeze — the tailscale smoke die is gone (interactivebuild 8 -> 7: the image bakes no tailscale and joins no tailnet), over the #1332b re-freeze — the launcherlib parser cleanup retires the tailnet-name die trio (requires-a-value, cannot-combine-with-attach, empty-label), launcherlib 23 -> 21 (the tailnet trio out, the stale-render import guard in), over the #944 re-freeze (afksync adds the cold-cache die naming the warm command) over the #896 re-freeze (launcherlib adds the lockfile-mismatch die naming bin/afk.sh --rebuild) over the #891 re-freeze (launcherlib adds one die: the absent FROM base names the by-hand docker pull) over the #830 re-freeze (the done banner prints, it no longer dies: -2 initrepolib donesummary): 5 (tui) + 12 (afk, #841 local-tsx refusal + #2205 post-run source guard) + 21 (launcherlib, #1332b: the tailnet trio out, the stale-render guard in) + 10 (keygate) + 7 (interactivebuild, #1332: the tailscale smoke die out) + 2 (clean) + 8 (shipmanifest generated module, #828) + 2 (launchers) + 16 (init-repo) + 1 (initrepolib context) + 7 (afksync) refusal sites + 2 README-anchor info lines (the #287 run-pipeline extraction moved the decorated-log mechanics into bin/lib/afkrunlog.sh; the launcher's source guard for it adds one die site — same shape as its five siblings; #328: the preflight's proxy-store branch adds one die — the store-invalid refusal names bin/migrate-proxy-stage1.sh; #334: the installer's key-gate proxy branch adds two dies — store-invalid (evidence: the proxylifecycle check output) and store-missing-keys (remedy: paste into the store's provider-keys.env); #355: the launchers' --preflight probe arms each add one combine-refusal die — the probe takes no other argument; #357: launcherlib's store-absent launch refusal adds one die naming BOTH remedies (bin/bootstrap-store.sh + bin/migrate-proxy-stage1.sh), keygate's store-absent posture adds one info line, and the deleted .env gates' sites are gone; #500: the preflight's stale-AUTO_MERGE arm adds afksync's seventh die — the ref that cannot be cleared names the by-hand `git update-ref -d`; #497: the interactive smoke adds one die — the image must carry the pinned gitleaks binary or every fresh sandbox hits the pre-commit install hint; #597: the interactive launcher's source guard for the shipped advisor-stage module is the fifth site of its shape — 5 (tui); #617: the AFK launcher's source guard for the same shipped module is the sixth site of its shape — 9 (afk); #666: the installer split — the SETUP_DOC render refusal moved to bin/lib/initrepolib/context.sh and the done-summary module adds two dies (mktemp failure, render failure), both naming the re-run remedy; #828: the generated-file verify names its predicate and topology in each of eight refusals, all re-run bin/init-repo.sh; #716: the AFK launcher's review-chain preflight adds one die — the missing skill, agent or extension is named by the module's own error, the remedy is the installer); the #1332 re-freeze: the launchers retire the tailnet — each gains one die (the --name refusal names the retirement and its re-run remedy)");
  const r = traceAll(population, CTX);
  assert.deepEqual(
    r.failures,
    [],
    `dangling doc pointers (re-point the refusal or waive on the ticket — never mint a doc section to satisfy a pointer):\n  ${r.failures.map((f) => `${f.file}:${f.line} — ${f.kind} '${f.token}': ${f.detail}`).join("\n  ")}`,
  );
});

test("#168 target census: resolvable targets, exactly as counted at the freeze", () => {
  const { tallies } = traceAll(tracePopulation(), CTX);
  const flat = (kind) => Object.fromEntries([...(tallies.get(kind) ?? new Map()).entries()].sort());
  assert.deepEqual(flat("repo-path"), {
    "bin/afk.sh": 3, "bin/bootstrap-store.sh": 1, "bin/init-repo.sh": 52, "bin/lib/afklog.awk": 1, "bin/lib/afksync.sh": 1, "bin/lib/envcheck.sh": 1, "bin/lib/image/imagebuild.sh": 1, "bin/lib/image/pimirror.sh": 1, "bin/lib/launcherlib.sh": 2,
    "bin/lib/launchersession.sh": 1, "bin/lib/nodedeps.sh": 1, "bin/lib/slice/tpl/SETUP_ISSUE_TRACKER.md.tpl": 1, "bin/lib/slice/tpl/afk.sh.tpl": 1, "bin/lib/slice/tpl/tui.sh.tpl": 1, "bin/lib/tsname.sh": 1, "bin/lib/verdicts.sh": 1, "bin/migrate-proxy-stage1.sh": 4, "bin/tui.sh": 2, "docs/specs/install-refactor.md": 1,
  }, "19 distinct repo-relative paths, 77 mentions (this re-freeze: keygate's no-default-model die names bin/init-repo.sh as its re-run remedy — 51 -> 52; over the #2284 re-freeze: the launch skeleton's source guards refuse through the shared launcher_session_missing helper except bin/lib/verdicts.sh — its guard stays inline under the #2069 ruling — so the helper-guarded modules' names left the site text: bin/lib/herdrrelease.sh, bin/lib/launcherprelude.sh (x2), bin/lib/afklogrotate.sh, bin/lib/afkpostrun.sh, bin/lib/afkreport.sh, bin/lib/afkrunlog.sh out; bin/lib/afksync.sh 2 -> 1, bin/lib/launcherlib.sh 4 -> 2, bin/init-repo.sh 60 -> 51; bin/lib/launchersession.sh (x1) in via the TUI launcher's session guard, bin/lib/verdicts.sh staying x1 — the new launchersession suite pins those refusals byte-exactly instead; #2248 re-freeze: the launchers' source guards for the advisor-stage module are replaced by one shared guard for the launch prelude — bin/lib/advisorstage.sh (x2) out, bin/lib/launcherprelude.sh (x2) in, bin/init-repo.sh stays x60; #2205 re-freeze: the AFK launcher's source guard for the post-run phase module adds bin/lib/afkpostrun.sh (new) and one more bin/init-repo.sh mention — x60; #2069 re-freeze: the TUI launcher's source guard for the shipped verdicts module names bin/lib/verdicts.sh (new) and, with the installer's own guard, two more bin/init-repo.sh mentions — x59; #1332 re-freeze: the tailscale smoke die is gone, so bin/init-repo.sh drops to 57; #830 re-freeze: the donesummary module lost both dies — bin/init-repo.sh x57; #328/#334 re-freeze: the preflight's store-invalid die + keygate's store-invalid die name bin/migrate-proxy-stage1.sh (keygate's store-missing-keys die routes to the store's provider-keys.env instead — migrate cannot restore a lost key); #357 re-freeze: launcherlib's store-absent refusal names BOTH remedies — bin/bootstrap-store.sh (new mention) and bin/migrate-proxy-stage1.sh (now x4: launcherlib's store-absent die + keygate's store-absent posture join the #328/#334 pair) — on disk; #597: the launcher's source guard for the shipped advisor stage module adds the module (x1) and one more bin/init-repo.sh mention (the remedy its sentence names); #617: the AFK launcher's same-shaped source guard adds the module's second mention (x2) and one more bin/init-repo.sh mention — x48; #666 re-freeze: the installer split — the SETUP_DOC refusal's two mentions moved with it to bin/lib/initrepolib/context.sh and the initrepolib donesummary module's two dies each name the re-run remedy (bin/init-repo.sh x50)) — all exist on disk (existence-only rule)");
  assert.deepEqual(flat("flag"), { "--afk": 1, "--attach": 1, "--clean": 2, "--help": 3, "--model": 5, "--name": 2, "--preflight": 3, "--rebuild": 2, "--thinking": 2, "--yes": 1 },
    "9 distinct repo flags (this re-freeze: keygate's no-default-model die names --model as the by-hand choice — 4 -> 5; AFK --model: the launcher model refusal names the flag once, 3 -> 4) (incl. removed-of-record --afk, the #189 module-CLI --preflight, and the #242 launcher --name/--attach, now grounded from launcherlib.sh's parse arms) (accepted now also spans the module CLI surfaces — parseModuleCliFlags) (#355 re-freeze: the probe combine-refusal dies name --preflight twice and echo the real-launch flags they refuse to mix with) (#1332b re-freeze: the tailnet-name die trio died with the parser cleanup — --attach 3 -> 1, --name 8 -> 2 (the two launcher refusals and the spec-verify sentence))");
  assert.deepEqual(flat("var"), { "$DF": 1, "$ENV_FILE": 1, "$MODELS_SRC": 4 },
    "3 resolvable vars via the assignment map (#285 re-freeze: the launcher input-line vars $TUI/$MAIN/$EPI died with the moved preflight; the tui drift refusal keeps $DF via the tui's assignment line; the moved ensure-refusals quote lowercase locals instead)");
  assert.deepEqual(flat("host-path"), { "~/.pi/agent/models.json": 3, "~/.pi/agent/settings.json": 1 },
    "host paths ground via the README Host prerequisites mention — never disk-checked (CI has no such file); this re-freeze: keygate's no-default-model die names ~/.pi/agent/models.json (the copied-set source, 2 -> 3) and ~/.pi/agent/settings.json (x1 in, now documented in the section)");
  assert.deepEqual(flat("tool"), { brew: 4, colima: 4, docker: 6, git: 10, jq: 1, node: 1 },
    "6 distinct tools, every mention documented in the whitelist section (#2069: git 9 -> 10 — the installer's verdicts source guard names the re-pull recipe; #1332 re-freeze: docker 7 -> 6, the tailscale smoke die's docker run recipe is gone; #830 re-freeze: git 10 -> 9, the deleted render-failure die named git pull; #285 re-freeze: the docker gate died in the launchers and now lives in launcherlib.sh — brew/colima/docker mentions re-tallied there; #666 re-freeze: the initrepolib donesummary render-failure die's re-pull recipe adds the ninth git mention)");
  assert.deepEqual(flat("readme-anchor"), { "Host prerequisites": 2 }, "both anchors name the pinned section");
});

test("#168 skip tallies are exact equalities — a new silent skip must red", () => {
  const { tallies } = traceAll(tracePopulation(), CTX);
  const flat = (kind) => Object.fromEntries([...(tallies.get(kind) ?? new Map()).entries()].sort());
  assert.deepEqual(flat("flag-external"), { "--abort": 4, "--entrypoint": 2, "--rm": 2, "-A3": 1, "-c": 2, "-d": 2, "-la": 2, "-r": 1 },
    "external tool surface (docker/git probes; -r is keygate's embedded jq -r; -A3 and -d are the #225 stop-path die's grep -A3 and docker run -d; #1332 re-freeze: the tailscale-smoke die took --entrypoint/--rm/-c each and its tail -n 40 with it; #283 re-freeze: the afk smoke die's --entrypoint/--rm recipe moved into imagebuild.sh; #500: the afksync mid-operation die names all four abort verbs (merge/cherry-pick/revert/rebase --abort) and its stale-AUTO_MERGE arm names git update-ref -d)");
  assert.deepEqual(flat("var-skip"), {
    "$IMAGE": 3, "$PK_MODEL_ERR": 2, "$PK_REFUSAL_TEXT": 1, "$PK_REQUIRED_LIST": 1,
    "$PREV_MODEL_REF": 1, "$PREV_PROVIDER": 1, "$P_TR": 1, "$PROXY_STORE_DIR": 7, "$REPO": 4, "$SCRIPT_DIR": 3,
    "$SETUP_DOC": 1, "$THINKING": 1,
  }, "14 named vars quote runtime state, not targets (#2069: $SCRIPT_DIR x3 — the installer's verdicts source guard echoes the resolved module path; #1332 re-freeze: $IMAGE drops to 3, the tailscale smoke die is gone; #1332b re-freeze: $NAME_RAW died with the tailnet-name refusal trio — the parser no longer captures the value); work-order list + #242's $NAME_RAW — the raw --name value the user passed, echoed verbatim in the launcherlib refusal; #283 re-freeze: $HASH_INPUTS died with the inline HASH_INPUTS array; #285 re-freeze: $IMG's census entries moved into image_ensure's params and the lib's empty-label die quotes $NAME_RAW once; #328: $PROXY_STORE_DIR is the resolved store dir echoed verbatim in the store-invalid die; #334: $PROXY_STORE_DIR x5 spans launcherlib + keygate's proxy-branch dies and info (resolved store dir, runtime state), $PK_REQUIRED_LIST is the declared key-names list quoted in keygate's store-missing-keys die; #357 re-freeze: $PROXY_STORE_DIR x7 — launcherlib's store-absent die and keygate's store-absent posture info each echo the resolved dir)");
  assert.deepEqual(flat("var-shell"), { "$1": 3, "$base": 2, "$cid": 2, "$df": 4, "$epi": 1, "$f": 6, "$kind": 1, "$label": 1, "$lock": 1, "$models": 1, "$runner": 3, "$spec": 1, "$tok": 1, "$topo": 7 }, "positionals/lowercase locals quote state ($cid ×2 is the #225 stop-path die's inspect-with recipe; $df/$runner/$models/… are launcherlib's ensure-refusal locals, #285 re-freeze; #1332b: $mode died with launcher_stage_name; $runner/$spec are the stale-render guard's locals, #1332b)" );
  assert.deepEqual(flat("path-absolute"), {
    "/home/agent/.pi": 1, "/home/agent/.pi/agent": 1, "/home/agent/.pi/agent/extensions": 1,
    "/home/agent/.pi/agent/npm/node_modules": 1, "/usr/local/bin/sandcastle-entrypoint.sh": 1,
  }, "container namespace — never resolved repo-relative (work order table listed the entrypoint class; the interactivebuild probe paths are the same class; #219's tailscaled.log pointer died with the tailscale smoke die, #1332)");
  assert.deepEqual(flat("namespace"), { ".sandcastle/": 1, ".sandcastle/.env": 1, ".sandcastle/afklock.mjs": 1, ".sandcastle/afksync.mjs": 1 }, "provisioning products / git-managed — grounded, not skipped silently (#218 re-freeze adds the shipped runtime modules)");
  assert.deepEqual(flat("url"), { "https://nodejs.org": 1 }, "network — out of scope by construction");
  assert.deepEqual(flat("issue-ref"), { "#158": 1, "#24": 1 }, "issue refs need the API — counted skips; a plausible later ticket covers them");
});

test("#168 the shared HEADING constant matches a live README heading and locates the whitelist section", () => {
  const line = readFileSync(R("README.md"), "utf8").split("\n").find((l) => l.startsWith("#") && l.includes(README_HEADING));
  assert.ok(line, `no README heading carries "${README_HEADING}" — renamed away? Re-point the ONE constant in harness/lib/doctrace.mjs (the anchor class AND the tool whitelist consume it); never mint a section to satisfy a pointer`);
  assert.ok(CTX.prereqText.includes("~/.pi/agent/models.json"), "the section grounds the host-path class");
  assert.ok(["brew", "colima", "docker", "git", "jq", "node"].every((t) => CTX.prereqText.includes(t)), "the section is the tool whitelist");
});

test("#168 the namespace exemption is grounded: GLOSSARY's scaffold entry exists and names .sandcastle/", () => {
  const para = CTX.glossaryText.split(/\n\n/).find((p) => p.startsWith("**scaffold**"));
  assert.ok(para, "the .sandcastle/** skip class rests on the scaffold entry");
  assert.ok(para.includes(".sandcastle/"), "the entry must name the exempted namespace");
  assert.ok(glossaryHas("scaffold", CTX.glossaryText), "glossaryHas agrees with the paragraph scan");
});

test("#168 teeth: flags bite both ways", () => {
  const unknown = traceSite(TEETH.unknownFlag, CTX);
  assert.equal(unknown.ok, false, "--clen must red: neither accepted, removed-of-record, nor external surface");
  assert.deepEqual(unknown.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["flag:--clen"]);
  const removed = traceSite(TEETH.removedFlagPasses, CTX);
  assert.equal(removed.ok, true, "a removed-of-record mention is grounding, not presence");
});

test("#168 teeth: paths and vars bite both ways", () => {
  const dangling = traceSite(TEETH.danglingPath, CTX);
  assert.equal(dangling.ok, false, "a repo path not on disk must red");
  assert.deepEqual(dangling.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["repo-path:bin/lib/nosuchmodule.sh"]);
  assert.equal(traceSite(TEETH.livePathPasses, CTX).ok, true);
  const unknownVar = traceSite(TEETH.unknownVar, CTX);
  assert.equal(unknownVar.ok, false, "a named var outside the assignment map and the skip inventory must red");
  assert.deepEqual(unknownVar.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["var:$NOSUCHVAR"]);
  assert.equal(traceSite(TEETH.skipVarPasses, CTX).ok, true, "runtime-state vars skip, counted");
});

test("#168 teeth: tools, GLOSSARY and anchors bite both ways", () => {
  const fake = traceSite(TEETH.fakeTool, CTX);
  assert.equal(fake.ok, false, "foobarnotreal not found must red: absent from the README whitelist section");
  assert.deepEqual(fake.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["tool:foobarnotreal"]);
  assert.equal(traceSite(TEETH.liveToolPasses, CTX).ok, true);
  const term = traceSite(TEETH.danglingGlossary, CTX);
  assert.equal(term.ok, false, "a dangling **term** must red (0 live refs today; the class is load-bearing the day one appears)");
  assert.deepEqual(term.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["glossary:nosuchterm"]);
  assert.equal(traceSite(TEETH.liveGlossaryPasses, CTX).ok, true);
  const renamed = traceSite(TEETH.renamedAnchor, CTX);
  assert.equal(renamed.ok, false, "an anchor phrase no live heading carries must red");
  assert.deepEqual(renamed.targets.filter((t) => !t.ok).map((t) => `${t.kind}:${t.token}`), ["readme-anchor:Host prerequisites expanded"]);
  assert.equal(traceSite(TEETH.liveAnchorPasses, CTX).ok, true);
});
