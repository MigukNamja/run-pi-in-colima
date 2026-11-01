// errtrap.sh tests — the installer's report-only ERR banner (#160).
//
// Catches: banner presence and shape on an unguarded failure (failing
// file:line, phase, last info step as "last step:", the re-run hint), exit
// status preservation (the handler exits with the ORIGINAL status — 1 and
// non-1), the errtrace contract (a failure inside a phase FUNCTION still
// banners — without set -E it never would), the report-only guarantee
// (guarded contexts — `|| die`, `if`, `&&` — never fire the trap and keep
// their own wording; success paths are byte-silent), and the static wiring
// (init-repo.sh arms it before phase work, info() records, every phase
// dispatch names itself, both image_hash_compute call sites are explicitly
// `|| die`-guarded, and errtrap.sh stays OUT of the shipped-files manifest —
// installer-private, provisioned repos never receive it).
// Misses: real installer runs (docker/keys) and bash-version-specific trap
// internals beyond the documented contracts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ERRTRAP = join(ROOT, "bin", "lib", "errtrap.sh");

// Runs a fixture script that sources the real module. The fixture is written
// to a temp dir; the source path is substituted so the fixture is readable
// in assertions (the banner carries the fixture's basename + failing line).
function runFixture(body) {
  const dir = mkdtempSync(join(tmpdir(), "errtrap-"));
  const script = join(dir, "fixture.sh");
  writeFileSync(script, `set -euo pipefail\nERRTRAP="${ERRTRAP}"\n${body}\n`);
  const r = spawnSync("bash", [script], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { ...r, script };
}

const PRELUDE = [
  'source "$ERRTRAP"',
  // fixture defines info() and die() byte-identically to bin/init-repo.sh
  // (the module owns neither — the installer does; including its colors, so
  // "keeps its exact wording" is asserted against the REAL die). The
  // errtrap_record tail is the wiring under test.
  "BOLD=$'\u001b[1m'; DIM=$'\u001b[2m'; RED=$'\u001b[31m'; GREEN=$'\u001b[32m'; YELLOW=$'\u001b[33m'; OFF=$'\u001b[0m'",
  'info() { printf \'%s\\n\' "${GREEN}==>${OFF} $*"; errtrap_record "$*"; }',
  'die()  { printf \'%s\\n\' "${RED}ERROR:${OFF} $*" >&2; exit 1; }',
  "errtrap_install",
  "errtrap_phase 'smoke test phase'",
  'info "about to do the fragile step"',
].join("\n");

test("#160 unguarded failure: banner (file:line, phase, last step, re-run hint), original status preserved", () => {
  const r = runFixture(`${PRELUDE}\nfalse`);
  assert.equal(r.status, 1, "set -e still aborts — the trap is report-only");
  assert.match(r.stderr, /ERROR: installer step failed \(status 1\) at fixture\.sh:\d+/);
  assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
  assert.doesNotMatch(r.stderr, /unbound variable/, "the handler is self-contained — no installer color/helper borrowed");
  assert.match(r.stderr, /phase: smoke test phase/);
  assert.match(r.stderr, /last step: about to do the fragile step/);
  assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
  assert.match(r.stdout, /==>.\[0m about to do the fragile step/, "the info banner itself still prints to stdout (real colors — fixture mirrors the installer)");
});

test("#160 non-1 statuses are preserved too (the handler never rewrites the code)", () => {
  const r = runFixture(`${PRELUDE}\nfail7() { return 7; }\nfail7`);
  assert.equal(r.status, 7, `the failing command's status must survive: ${r.stderr}`);
  assert.match(r.stderr, /\(status 7\)/);
});

test("#160 errtrace contract: a failure INSIDE a phase function banners with the phase's context", () => {
  const r = runFixture(
    `${PRELUDE}\nphase_something() {\n  info "inside the phase"\n  false\n}\nphase_something`,
  );
  assert.equal(r.status, 1);
  assert.match(r.stderr, /installer step failed \(status 1\) at fixture\.sh:\d+/);
  // Bash quirk (pinned): the ERR trap's LINENO inside a function reports the
  // CALL SITE (the phase dispatch line), not the inner failing line — the
  // phase + last step carry the real context. If a bash upgrade starts
  // reporting the inner line, this assertion is the one to relax.
  assert.match(r.stderr, /last step: inside the phase/);
});

test("#160 report-only: guarded contexts never fire — || die keeps its exact wording", () => {
  const r = runFixture(`${PRELUDE}\nfalse || die "custom remedy text"`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /custom remedy text/);
  assert.doesNotMatch(r.stderr, /installer step failed/, "an explicit || die policy owns the failure — no duplicate banner");
});

test("#160 report-only: a FUNCTION failing in a guarded context never fires — the guard's fallback runs", () => {
  // The subtle bash case: errtrace puts the trap inside functions, so the
  // question is whether a phase-style function called as `fn || fallback`
  // (or `if fn`) banners when its BODY fails. Bash semantics say no — the
  // whole invocation is a guarded context. This pins it: version drift in
  // bash's trap suppression would show up here as a spurious banner.
  const r = runFixture(
    `${PRELUDE}\nphase_flaky() {\n  false\n}\nphase_flaky || echo "fallback ran"\necho done`,
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "", "no banner for a function invoked in a guarded context");
  assert.match(r.stdout, /fallback ran/);
  assert.match(r.stdout, /done/);
});

test("#160 report-only: if-conditions and && lists never fire; success paths are byte-silent", () => {
  const r = runFixture(
    [
      PRELUDE,
      'if false; then echo took-if; else echo took-else; fi',
      "false && echo never-runs",
      'info "still going"',
      "echo done",
    ].join("\n"),
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "", "no banner anywhere on a guarded-only run");
  assert.match(r.stdout, /took-else/);
  assert.match(r.stdout, /done/);
});

test("#178 command substitution: a real failure banners exactly ONCE — the parent, at the assignment line", () => {
  // The old "double-print" is gone (#178): the subshell instance of the trap
  // is silent (BASH_SUBSHELL > 0), so the parent's assignment-line banner is
  // the whole report — one, correctly attributed.
  const r = runFixture(`${PRELUDE}\nV="$(false)"\necho "unreachable"`);
  assert.equal(r.status, 1);
  const banners = r.stderr.match(/installer step failed/g) ?? [];
  assert.equal(banners.length, 1, `the parent banner is the only one: ${r.stderr}`);
  assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
  assert.doesNotMatch(r.stdout, /unreachable/);
});

test("#178 substitution failure: the ORIGINAL status survives the silent subshell and the banner", () => {
  const r = runFixture(`${PRELUDE}\nfail7() { return 7; }\nV="$(fail7)"`);
  assert.equal(r.status, 7, `the failing command's status must survive: ${r.stderr}`);
  const banners = r.stderr.match(/installer step failed/g) ?? [];
  assert.equal(banners.length, 1);
  assert.match(r.stderr, /\(status 7\)/);
});

test("#178 guarded substitution: a value-returning non-zero NEVER banners (the macOS bash 3.2 case)", () => {
  // nd_esbuild_mismatch returns 1 to say "tree fine / not installed" and is
  // called as `found="$(…)" || return 0`. On pre-4.4 bash (macOS ships 3.2)
  // the caller's -e-ignored || context does NOT extend into the $( )
  // subshell, so the ERR trap fired THERE — a bogus "installer step failed
  // (status 1) at init-repo.sh:69" banner (wrong file, stale phase) that
  // exited only the subshell while the run continued (#178, seen live).
  // Pinned: silence, fallback runs, status 0.
  const r = runFixture(`${PRELUDE}\nv="$(false)" || echo "fallback ran"\necho done`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "", "no banner for a legitimate non-zero inside a guarded substitution");
  assert.match(r.stdout, /fallback ran/);
  assert.match(r.stdout, /done/);
});

test("#160 wiring: init-repo.sh arms the trap before phase work; info() records; every phase names itself", () => {
  const src = readFileSync(join(ROOT, "bin", "init-repo.sh"), "utf8");
  const installAt = src.indexOf("errtrap_install");
  const firstPhaseAt = src.indexOf("errtrap_phase");
  const sourceAt = src.indexOf('source "$SCRIPT_DIR/lib/errtrap.sh"');
  assert.ok(sourceAt > -1, "the module is sourced");
  assert.ok(installAt > -1, "the trap is armed");
  assert.ok(firstPhaseAt > installAt, "phase naming starts after the arm");
  const armedBeforeFirstSource = src.indexOf('source "$SCRIPT_DIR/lib/dockerignore.sh"');
  assert.ok(installAt < armedBeforeFirstSource, "armed before ANY other module is sourced — no silent window");
  assert.match(src, /info\(\) \{ printf '%s\\n' "\$\{GREEN\}==>\$\{OFF\} \$\*"; errtrap_record "\$\*"; \}/, "info() records the last step");
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const phase of ["key gate", "models file", "AFK slice", "interactive scaffold", "launchers", "image build + smoke"]) {
    assert.match(src, new RegExp(`errtrap_phase "[^"]*${escapeRe(phase)}`), `phase named: ${phase}`);
  }
});

test("#160 wiring: both image_hash_compute call sites are explicitly || die-guarded (the known-fragile substitutions)", () => {
  // #152 C4: the interactive call site moved (byte-verbatim) into the
  // interactive build phase module — the AFK one stays in its own module.
  const ibuild = readFileSync(join(ROOT, "bin", "lib", "interactivebuild.sh"), "utf8");
  assert.match(ibuild, /IMAGE_HASH="\$\(image_hash_compute "\$\{HASH_INPUTS\[@\]\}"\)" \\\n\s*\|\| die "image hash compute failed/, "the interactive-side hash substitution names the remedy");
  const afk = readFileSync(join(ROOT, "bin", "lib", "afkslice.sh"), "utf8");
  assert.match(afk, /IMAGE_HASH_AFK="\$\(image_hash_compute "\$AFK_DF" \.sandcastle\/entrypoint\.sh\)" \\\n\s*\|\| die "AFK image hash compute failed/, "the AFK-side hash substitution names the remedy");
});

test("#160 errtrap.sh is installer-private: NOT in the shipped-files manifest", () => {
  // The shipped set's single owner is bin/lib/shipmanifest.sh (#152 C1) —
  // the manifest is read from there. The block is sliced with an anchored
  // regex (a bare indexOf(")") truncates at the first ) inside an entry
  // comment, which would make doesNotMatch vacuous) and the assertions run
  // against the PARSED entry list, not raw text — a length floor is not a
  // completeness proof.
  const manifestSrc = readFileSync(join(ROOT, "bin", "lib", "shipmanifest.sh"), "utf8");
  const m = manifestSrc.match(/^SHIPMANIFEST_ENTRIES=\(([^]*?)^\)$/m);
  assert.ok(m, "the manifest block must be sliceable from shipmanifest.sh");
  const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.equal(entries.length, 13, "the manifest must list the full shipped set (13 entries) — a truncated slice would undercount");
  for (const base of ["afk.sh", "tui.sh", "envcheck.sh", "herdrrelease.sh", "imagebuild.sh", "pimirror.sh", "nodedeps.sh", "tsname.sh", "afksync.sh", "afklog.awk", "afkmark.mjs", "afkreport.sh", "afklogrotate.sh"]) {
    assert.ok(entries.some((e) => e.endsWith(base)), `the manifest must list ${base}`);
  }
  assert.ok(
    entries.every((e) => !e.includes("shipmanifest")),
    "the manifest module itself is never a member of its own list (nor is errtrap.sh — the set is parsed, so comments cannot smuggle a false negative)",
  );
  assert.ok(entries.every((e) => !e.includes("errtrap")), "provisioned repos never receive the installer's failure banner");
});
