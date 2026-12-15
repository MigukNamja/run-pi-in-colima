import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runPipatch, runFile, patched, renderAssembled, RENDERED, SOURCE, SHARED, PIPATCHRENDER, TEMPLATE, VERIFY, pipatchTree } from "./lib/pipatch-harness.mjs";
import { verify, VERIFY_CHECKS } from "../src/pipatch-cli.mjs";

test("apply patches the installed pi tree and verify proves the render", (t) => {
	const dir = pipatchTree(t);
	const applied = runPipatch(["apply", "--root", dir]);
	assert.equal(applied.status, 0, applied.stderr);
	for (const label of ["code block open fence", "code block close fence", "code block indent default", "selection copy hook"]) {
		assert.match(applied.stdout, new RegExp(`^pipatch: ${label}: patched$`, "m"), `${label} reports patched`);
	}
	const chunk = patched(dir, "bundle/chunks/chunk-fixture.js");
	assert.ok(!chunk.includes("codeBlockBorder(`\\`\\`\\`"), "the opening fence push is gone");
	assert.ok(chunk.includes('let indent=this.theme.codeBlockIndent??"";'), "the indent default is empty");
	assert.ok(!chunk.includes('lines.push(this.theme.codeBlockBorder("```"))'), "the closing fence push is gone");
	const tui = patched(dir, "modes/interactive/tui-renderer.js");
	assert.ok(!tui.includes("await copyToClipboard(text);"), "the raw selection copy is gone");
	assert.match(tui, /globalThis\.__sandcastleClipboardSnapshot/, "the selection copy routes through the snapshot hook");
	const verified = runPipatch(["verify", "--root", dir]);
	assert.equal(verified.status, 0, verified.stderr);
	assert.match(verified.stdout, /fences hidden, indent default empty, selection copy hooked/);
});

test("apply is idempotent — a rebuilt image on an already-patched layer succeeds", (t) => {
	const dir = pipatchTree(t);
	assert.equal(runPipatch(["apply", "--root", dir]).status, 0);
	const again = runPipatch(["apply", "--root", dir]);
	assert.equal(again.status, 0, again.stderr);
	assert.equal((again.stdout.match(/: already$/gm) ?? []).length, 4, "every anchor reports already");
	assert.equal(runPipatch(["verify", "--root", dir]).status, 0);
});

test("verify refuses an unpatched tree instead of blessing it", (t) => {
	const dir = pipatchTree(t);
	const r = runPipatch(["verify", "--root", dir]);
	assert.equal(r.status, 1, "an unpatched image must fail the build, not ship silently");
	assert.match(r.stderr, /tui-renderer\.js does not carry the selection copy hook/);
});

test("a missing anchor fails the build with the remedy, never a half-patched image", (t) => {
	const dir = pipatchTree(t);
	const file = join(dir, "dist", "bundle", "chunks", "chunk-fixture.js");
	const broken = readFileSync(file, "utf8").replace('lines.push(this.theme.codeBlockBorder("```")),', "");
	writeFileSync(file, broken);
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /code block close fence: expected exactly 1 occurrence/);
	assert.equal(readFileSync(file, "utf8"), broken, "the tree is validated before anything is written — no half-patched file");
});

test("a duplicated anchor fails the build — occurrence-count, not mere presence", (t) => {
	const dir = pipatchTree(t);
	const file = join(dir, "dist", "modes", "interactive", "tui-renderer.js");
	writeFileSync(file, readFileSync(file, "utf8").replace("await copyToClipboard(text);", "await copyToClipboard(text);\n\t\t\tawait copyToClipboard(text);"));
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /selection copy hook: expected exactly 1 occurrence .* found 2/);
});

test("two chunks carrying the code-branch hint is refused, not guessed between", (t) => {
	const dir = pipatchTree(t);
	const decoy = join(dir, "dist", "bundle", "chunks", "chunk-decoy.js");
	writeFileSync(decoy, 'export const decoy = "this.theme.codeBlock(x)";\n');
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /2 bundle chunk\(s\) carry this\.theme\.codeBlock\(/);
});

test("a --root that is not an installed pi package is refused", (t) => {
	const dir = pipatchTree(t);
	rmSync(join(dir, "package.json"));
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /is not an installed pi package/);
});

test("a missing --root is a usage error", () => {
	const r = runPipatch(["apply"]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /usage: pipatch <apply\|verify> --root/);
});

test("the Dockerfile bakes the payload and fails the image build closed", () => {
	const tpl = readFileSync(TEMPLATE, "utf8");
	const install = tpl.indexOf("RUN npm install -g __PI_CLI_PKG__");
	const copy = tpl.indexOf("COPY pipatch.mjs /tmp/pipatch.mjs");
	const apply = tpl.indexOf("node /tmp/pipatch.mjs apply --root");
	const verify = tpl.indexOf("node /tmp/pipatch.mjs verify --root");
	assert.ok(install !== -1, "the template still installs the CLI");
	assert.ok(copy > install, "the payload is copied after the CLI exists");
	assert.ok(apply > copy, "apply runs against the installed package");
	assert.ok(verify > apply, "verify runs after apply, in the same RUN");
	assert.match(tpl, /node \/tmp\/pipatch\.mjs verify --root "\$ROOT" \\\n && rm -f \/tmp\/pipatch\.mjs/, "the payload leaves no trace in the image");
});

test("an unreadable renderer file fails closed before anything is written", (t) => {
	const dir = pipatchTree(t);
	rmSync(join(dir, "dist", "modes", "interactive", "tui-renderer.js"));
	mkdirSync(join(dir, "dist", "modes", "interactive", "tui-renderer.js"));
	const chunk = join(dir, "dist", "bundle", "chunks", "chunk-fixture.js");
	const before = readFileSync(chunk, "utf8");
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /cannot read .*tui-renderer\.js/);
	assert.equal(readFileSync(chunk, "utf8"), before, "the renderer is gathered before the first write — no half-patched tree");
});

test("an unwritable renderer file is a fail-closed cannot-write", (t) => {
	const dir = pipatchTree(t);
	const renderer = join(dir, "dist", "modes", "interactive", "tui-renderer.js");
	try {
		const chunk = join(dir, "dist", "bundle", "chunks", "chunk-fixture.js");
		const chunkBefore = readFileSync(chunk, "utf8");
		chmodSync(renderer, 0o444);
		const r = runPipatch(["apply", "--root", dir]);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /cannot write .*tui-renderer\.js/);
		assert.equal(readFileSync(chunk, "utf8"), chunkBefore, "#1904 the chunk this apply already wrote is back to its original bytes");
	} finally {
		chmodSync(renderer, 0o644);
	}
});

test("#1904 a file that does not parse after patching is written back whole, never left half-applied", (t) => {
	const dir = pipatchTree(t);
	const chunk = join(dir, "dist", "bundle", "chunks", "chunk-fixture.js");
	const renderer = join(dir, "dist", "modes", "interactive", "tui-renderer.js");
	const chunkBefore = readFileSync(chunk, "utf8");
	const rendererBefore = `${readFileSync(renderer, "utf8")}\nconst = ;\n`;
	writeFileSync(renderer, rendererBefore);
	const r = runPipatch(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /no longer parses after patching/);
	assert.match(r.stderr, /every file this apply wrote is back to its original bytes/);
	assert.equal(readFileSync(chunk, "utf8"), chunkBefore, "the chunk written before the broken file is back to its original bytes");
	assert.equal(readFileSync(renderer, "utf8"), rendererBefore, "the file that does not parse is back to its original bytes");
});

test("the rendered payload is the assembled render of the split sources and patches a tree on its own", (t) => {
	const r = renderAssembled();
	assert.equal(r.status, 0, r.stderr);
	assert.match(readFileSync(PIPATCHRENDER, "utf8"), /pipatch\.mjs/, "pipatchrender.sh assembles the split sources into .sandcastle/pipatch.mjs");
	assert.equal(r.text, readFileSync(RENDERED, "utf8"), ".sandcastle/pipatch.mjs must be the assembled render of pipatch-shared.mjs + pipatch-verify.mjs + pipatch-cli.mjs");
	const dir = pipatchTree(t);
	const applied = runFile(RENDERED, ["apply", "--root", dir]);
	assert.equal(applied.status, 0, applied.stderr);
	assert.equal((applied.stdout.match(/: patched$/gm) ?? []).length, 4, "the standalone payload patches all four anchors");
	assert.equal(runFile(RENDERED, ["verify", "--root", dir]).status, 0, "the standalone payload verifies the patched tree");
});

test("the entry keeps its export surface: verify and VERIFY_CHECKS re-exported, siblings beside it", () => {
	for (const file of [SOURCE, SHARED, VERIFY, RENDERED]) {
		assert.ok(readFileSync(file, "utf8").length > 0, `${file} exists`);
	}
	assert.ok(typeof VERIFY_CHECKS === "object" && VERIFY_CHECKS.length === 6, "VERIFY_CHECKS re-exported from the entry carries the six checks");
	assert.equal(typeof verify, "function", "verify re-exported from the entry");
});
