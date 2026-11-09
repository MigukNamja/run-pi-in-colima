import { test } from "node:test";
import assert from "node:assert/strict";
import { verify, VERIFY_CHECKS } from "../src/pipatch.mjs";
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
