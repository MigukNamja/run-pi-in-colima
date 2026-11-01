// /copycode (#264) — the repo-owned extension at
// .sandcastle/.pi/extensions/copy-code.ts: the deliberate-copy workaround for
// #258 (rendered code blocks paste fences, indent, and soft-wrap row breaks).
// The extension reads the RAW assistant transcript, so what it copies was
// never rendered — verbatim source, no fences, no two-space indent, no wrap
// newlines. Selection copy stays upstream (earendil-works/pi#11660).
//
// Two layers, both offline by construction (test.yml's standing rule):
//
// 1. THE WIRING (read-the-file-text, as test/skilltool.test.mjs does): the
//    static VALUE import of pi's copyToClipboard plus the factory's typeof
//    guard are the loud-failure property. Verified against installed pi 1.4.0:
//    jiti's CJS interop degrades a MISSING named export to `undefined` — it
//    does NOT throw at load — so the guard is what makes a moved/renamed
//    export a startup load error (pi reports it and exits 1 in print mode)
//    instead of a silently-dead command. And the sync target is user-scope
//    (/home/agent/.pi/agent/extensions — tui.mts's piSyncHooks), which pi
//    loads without the project-trust gate.
//
// 2. THE BEHAVIOR (executed, not grepped): a child process imports the REAL
//    committed bytes under tsx and runs the parser matrix (A1: tildes, info
//    strings, nested longer fences, 1–3-space indents, 4-space non-fence,
//    CRLF, no-fence, unclosed) and the handler matrix (recency order, N-newest,
//    text-parts-only filtering, the A3 warning paths that must never throw)
//    against a resolve hook that stands in for pi's specifier the same way
//    pi's own jiti loader aliases it. Skips with a named reason where tsx
//    cannot run (#191), like every other tsx-driven suite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tsxSkipOption } from "./lib/tsx-runtime.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXT = join(ROOT, ".sandcastle", ".pi", "extensions", "copy-code.ts");
const TUI = join(ROOT, ".sandcastle", "tui.mts");
const CHILD = join(ROOT, "test", "fixtures", "copycode-child.mjs");

const tsxSkip = tsxSkipOption();

// ---------------------------------------------------------------------------
// 1. The wiring
// ---------------------------------------------------------------------------

test("the extension ships in the synced dir and registers exactly /copycode", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /export default function \(pi: ExtensionAPI\)/, "a default factory — the only surface pi consumes");
	assert.match(src, /registerCommand\("copycode"/, "the command registers as /copycode");
	assert.match(src, /description: "Copy a code block verbatim/, "the description names the verbatim promise");
});

test("copyToClipboard is a static VALUE import guarded at factory time — a moved export dies loudly at load (A5)", () => {
	const src = readFileSync(EXT, "utf8");
	// A runtime import, not a type-only one: it binds the name at module scope.
	assert.match(
		src,
		/^import \{ copyToClipboard, type ExtensionAPI \} from "@earendil-works\/pi-coding-agent";$/m,
		"the static value import pins the loud-failure contract",
	);
	assert.ok(!src.includes("await import("), "no dynamic-import fallback that would defer the failure to first invocation");
	// pi's jiti loader degrades a missing named export to `undefined` (CJS
	// interop), so the static import alone is NOT loud — the factory guard is:
	// a throw during factory execution is pi's load-error path (reported at
	// startup; print mode exits 1).
	assert.match(src, /if \(typeof copyToClipboard !== "function"\) \{/, "the factory guards the degraded import");
	assert.match(src, /throw new Error\(\s*"@earendil-works\/pi-coding-agent did not export copyToClipboard/, "the guard's error names the drift");
});

test("the success notify says sent-to-terminal, never copied — emission is not delivery", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /Sent \$\{block\.split\("\\n"\)\.length\} line\(s\) to the terminal clipboard/, "OSC 52 cannot be verified; the notify must not overclaim");
	assert.match(src, /ctx\.ui\.notify\(`Clipboard write failed: /, "a thrown clipboard error surfaces as an error notify");
});

test("the sync target is user-scope: tui.mts copies the extensions dir to the agent dir at container start", () => {
	const tui = readFileSync(TUI, "utf8");
	// The pre-existing piSyncHooks copy: repo extensions land OUTSIDE <cwd>/.pi,
	// so pi loads them without the project-trust gate (A4's premise) — and the
	// AFK image, which bakes no extensions (ADR-0003), stays untouched.
	assert.match(tui, /cp -a \/home\/agent\/workspace\/\.sandcastle\/\.pi\/extensions \/home\/agent\/\.pi\/agent\/extensions/, "the sync copies the whole dir; copy-code.ts rides it with no plumbing change");
});

// ---------------------------------------------------------------------------
// 2. The behavior: the real bytes, executed under tsx
// ---------------------------------------------------------------------------

test("parser + handler matrix against the real extension bytes", { skip: tsxSkip }, () => {
	// NODE_PATH gives the CJS-shaped import chain a stub for pi's specifier (the
	// repo is `type: "commonjs"`, so tsx compiles the extension to CJS and its
	// import resolves through Module._resolveFilename, past ESM hooks).
	const r = spawnSync(process.execPath, ["--import", "tsx", CHILD], {
		encoding: "utf8",
		cwd: ROOT, // tsx resolves from the repo's node_modules
		env: {
			...process.env,
			NODE_PATH: join(ROOT, "test", "fixtures", "copycode-stub-node-modules"),
		},
		timeout: 60_000,
	});
	assert.equal(r.status, 0, `child failed (${r.status}):\n${r.stderr}`);
	assert.match(r.stdout, /COPYCODE-CHILD-OK/, "the harness ran to completion");
});
