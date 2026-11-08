import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SOURCE = join(ROOT, "tui-run", "src", "pipatch.mjs");
const RENDERED = join(ROOT, ".sandcastle", "pipatch.mjs");
const FIXTURE = join(ROOT, "test", "fixtures", "pipatch-tree");
const TEMPLATE = join(ROOT, "bin", "lib", "tpl", "Dockerfile.tpl");

function run(args, cwd) {
	const r = spawnSync(process.execPath, [SOURCE, ...args], { encoding: "utf8", cwd });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function tree(t) {
	const dir = mkdtempSync(join(tmpdir(), "pipatch-"));
	cpSync(FIXTURE, dir, { recursive: true });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function patched(dir, rel) {
	return readFileSync(join(dir, "dist", rel), "utf8");
}

test("apply patches the installed pi tree and verify proves the render", (t) => {
	const dir = tree(t);
	const applied = run(["apply", "--root", dir]);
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
	const verified = run(["verify", "--root", dir]);
	assert.equal(verified.status, 0, verified.stderr);
	assert.match(verified.stdout, /fences hidden, indent default empty, selection copy hooked/);
});

test("apply is idempotent — a rebuilt image on an already-patched layer succeeds", (t) => {
	const dir = tree(t);
	assert.equal(run(["apply", "--root", dir]).status, 0);
	const again = run(["apply", "--root", dir]);
	assert.equal(again.status, 0, again.stderr);
	assert.equal((again.stdout.match(/: already$/gm) ?? []).length, 4, "every anchor reports already");
	assert.equal(run(["verify", "--root", dir]).status, 0);
});

test("verify refuses an unpatched tree instead of blessing it", (t) => {
	const dir = tree(t);
	const r = run(["verify", "--root", dir]);
	assert.equal(r.status, 1, "an unpatched image must fail the build, not ship silently");
	assert.match(r.stderr, /tui-renderer\.js does not carry the selection copy hook/);
});

test("a missing anchor fails the build with the remedy, never a half-patched image", (t) => {
	const dir = tree(t);
	const file = join(dir, "dist", "bundle", "chunks", "chunk-fixture.js");
	const broken = readFileSync(file, "utf8").replace('lines.push(this.theme.codeBlockBorder("```")),', "");
	writeFileSync(file, broken);
	const r = run(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /code block close fence: expected exactly 1 occurrence/);
	assert.match(r.stderr, /ADR-0036/, "the failure names the ADR a reader needs");
	assert.equal(readFileSync(file, "utf8"), broken, "the tree is validated before anything is written — no half-patched file");
});

test("a duplicated anchor fails the build — occurrence-count, not mere presence", (t) => {
	const dir = tree(t);
	const file = join(dir, "dist", "modes", "interactive", "tui-renderer.js");
	writeFileSync(file, readFileSync(file, "utf8").replace("await copyToClipboard(text);", "await copyToClipboard(text);\n\t\t\tawait copyToClipboard(text);"));
	const r = run(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /selection copy hook: expected exactly 1 occurrence .* found 2/);
});

test("two chunks carrying the code-branch hint is refused, not guessed between", (t) => {
	const dir = tree(t);
	const decoy = join(dir, "dist", "bundle", "chunks", "chunk-decoy.js");
	writeFileSync(decoy, 'export const decoy = "this.theme.codeBlock(x)";\n');
	const r = run(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /2 bundle chunk\(s\) carry this\.theme\.codeBlock\(/);
});

test("a --root that is not an installed pi package is refused", (t) => {
	const dir = tree(t);
	rmSync(join(dir, "package.json"));
	const r = run(["apply", "--root", dir]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /is not an installed pi package/);
});

test("a missing --root is a usage error", () => {
	const r = run(["apply"]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /usage: pipatch\.mjs <apply\|verify> --root/);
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

test("the rendered payload is byte-identical to its source", () => {
	assert.equal(readFileSync(RENDERED, "utf8"), readFileSync(SOURCE, "utf8"), ".sandcastle/pipatch.mjs must be a render of tui-run/src/pipatch.mjs");
});
