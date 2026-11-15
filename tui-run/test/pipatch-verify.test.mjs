import { test } from "node:test";
import assert from "node:assert/strict";
import { verify, VERIFY_CHECKS } from "../src/pipatch-cli.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, tree } from "./lib/pipatch-harness.mjs";

const CHUNK = "/installed/pi/dist/bundle/chunks/chunk-fixture.js";
const TUI_RENDERER = "/installed/pi/dist/modes/interactive/tui-renderer.js";

function happyContext(over = {}) {
	return {
		chunk: CHUNK,
		tui: TUI_RENDERER,
		tuiText: "const snap = globalThis.__sandcastleClipboardSnapshot;\nawait copyToClipboard(typeof snap === \"function\" ? (snap(text) ?? text) : text);",
		imported: { value: { Markdown: class {}, getMarkdownTheme: () => ({}) } },
		prepared: { value: { codeBlockIndent: "" } },
		rendered: { [80]: { plain: ["rm -rf /tmp/pipatch-sample"] }, [24]: { plain: ["rm -rf /tmp/pipatch-sample"] } },
		...over,
	};
}

function checkOf(name) {
	return VERIFY_CHECKS.find((entry) => entry.name === name).check;
}

function refused(check, context, pattern) {
	const r = check(context);
	assert.equal(r.ok, false, `expected a refusal, got ok: ${JSON.stringify(r)}`);
	assert.match(r.detail, pattern);
}

async function verifyTree(t, mutate) {
	const dir = tree(t);
	if (mutate) mutate(dir);
	return verify(dir);
}

test("the verify checks are named data in a fixed order", () => {
	assert.deepEqual(
		VERIFY_CHECKS.map((entry) => entry.name),
		[
			"selection copy hook",
			"bundle chunk imports",
			"renderer exports",
			"markdown theme initializes",
			"pane-width render hides fences and indent",
			"narrow render hides fences",
		],
	);
	for (const entry of VERIFY_CHECKS) assert.equal(typeof entry.check, "function", `${entry.name} carries a check`);
});

test("check selection copy hook — a renderer without the snapshot hook is refused, never blessed", () => {
	const check = checkOf("selection copy hook");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ tuiText: "await copyToClipboard(text);" }), /tui-renderer\.js does not carry the selection copy hook — apply did not run, or a later step rewrote it/);
});

test("check bundle chunk imports — an import failure is reported with the reason, not swallowed", () => {
	const check = checkOf("bundle chunk imports");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ imported: { error: "SyntaxError: unexpected token" } }), /cannot import \/installed\/pi\/dist\/bundle\/chunks\/chunk-fixture\.js to render a sample code block: SyntaxError: unexpected token/);
});

test("check renderer exports — a chunk without Markdown/getMarkdownTheme names the remedy", () => {
	const check = checkOf("renderer exports");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ imported: { value: {} } }), /exports no Markdown\/getMarkdownTheme — .*ADR-0036/);
});

test("check markdown theme initializes — a failed theme init is reported with the reason", () => {
	const check = checkOf("markdown theme initializes");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ prepared: { error: "getMarkdownTheme is not a function" } }), /cannot initialize the markdown theme to render a sample block: getMarkdownTheme is not a function/);
});

test("check pane-width render — a throw, a fence row, an indent and a lost sample line are each refused", () => {
	const check = checkOf("pane-width render hides fences and indent");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ rendered: { [80]: { error: "boom" }, [24]: { plain: [] } } }), /rendering at width 80 threw: boom/);
	refused(
		check,
		happyContext({ rendered: { [80]: { plain: ["```zsh", "rm -rf /tmp/pipatch-sample"] }, [24]: { plain: [] } } }),
		/rendered output at width 80 still shows a fence row or a leading indent:\n```zsh/,
	);
	refused(check, happyContext({ rendered: { [80]: { plain: ["  rm -rf /tmp/pipatch-sample"] }, [24]: { plain: [] } } }), /still shows a fence row or a leading indent/);
	refused(
		check,
		happyContext({ rendered: { [80]: { plain: ["nothing here"] }, [24]: { plain: [] } } }),
		/rendered output at width 80 lost the code line "rm -rf \/tmp\/pipatch-sample"/,
	);
});

test("check narrow render — a throw and a fence row at width 24 are refused", () => {
	const check = checkOf("narrow render hides fences");
	assert.equal(check(happyContext()).ok, true);
	refused(check, happyContext({ rendered: { [80]: { plain: [] }, [24]: { error: "boom" } } }), /rendering at width 24 threw: boom/);
	refused(check, happyContext({ rendered: { [80]: { plain: [] }, [24]: { plain: ["```sh"] } } }), /rendered output at width 24 still shows a fence row or a leading indent/);
});

test("verify through its exported function refuses an unpatched tree in-process", async (t) => {
	const result = await verifyTree(t);
	assert.equal(result.ok, false);
	assert.match(result.detail, /tui-renderer\.js does not carry the selection copy hook/);
});

test("verify through its exported function blesses the patched tree in-process", async (t) => {
	const dir = tree(t);
	const applied = run(["apply", "--root", dir]);
	assert.equal(applied.status, 0, applied.stderr);
	const result = await verify(dir);
	assert.deepEqual(result, { ok: true, detail: "" });
});

test("the first failing check is reported even when a later check would fail too", async (t) => {
	const result = await verifyTree(t, (dir) => {
		writeFileSync(join(dir, "dist", "bundle", "chunks", "chunk-fixture.js"), "this.theme.codeBlock(x);\nexport function broken() {\n");
	});
	assert.equal(result.ok, false);
	assert.match(result.detail, /does not carry the selection copy hook/, "the copy hook is the first check in the fixed order");
	assert.doesNotMatch(result.detail, /cannot import/, "the later import failure is not the reported one");
});

test("a patched tree whose chunk throws in initTheme refuses through the real gatherer catch, not a canned error", async (t) => {
	const dir = tree(t);
	assert.equal(run(["apply", "--root", dir]).status, 0);
	writeFileSync(
		join(dir, "dist", "bundle", "chunks", "chunk-fixture.js"),
		[
			"export function anchorProbe() { return this.theme.codeBlock(x); }",
			"export function getMarkdownTheme() { return {}; }",
			"export function initTheme() { throw new Error('theme init boom'); }",
			"export class Markdown { render() { return []; } }",
			"",
		].join("\n"),
	);
	const result = await verify(dir);
	assert.equal(result.ok, false);
	assert.match(result.detail, /cannot initialize the markdown theme to render a sample block: theme init boom/);
});

test("a patched tree whose renderer throws at render time refuses through the real gatherer catch", async (t) => {
	const dir = tree(t);
	assert.equal(run(["apply", "--root", dir]).status, 0);
	writeFileSync(
		join(dir, "dist", "bundle", "chunks", "chunk-fixture.js"),
		[
			"export function anchorProbe() { return this.theme.codeBlock(x); }",
			"export function getMarkdownTheme() { return {}; }",
			"export function initTheme() {}",
			"export class Markdown { render() { throw new Error('render boom'); } }",
			"",
		].join("\n"),
	);
	const result = await verify(dir);
	assert.equal(result.ok, false);
	assert.match(result.detail, /rendering at width 80 threw: Error: render boom/, "the catch reports the error's stack (renderSample's err.stack || err.message)");
});
