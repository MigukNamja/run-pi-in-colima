import { renderPipatchAssembly } from "../../../harness/lib/pipatchrender.mjs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const SOURCE = join(ROOT, "tui-run", "src", "pipatch-cli.mjs");
export const SHARED = join(ROOT, "tui-run", "src", "pipatch-shared.mjs");
export const VERIFY = join(ROOT, "tui-run", "src", "pipatch-verify.mjs");
export const RENDERED = join(ROOT, ".sandcastle", "pipatch.mjs");
export const FIXTURE = join(ROOT, "harness", "fixtures", "pipatch-tree");
export const TEMPLATE = join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.tpl");
export const PIPATCHRENDER = join(ROOT, "bin", "lib", "slice", "pipatchrender.sh");

export function runPipatch(args, cwd) {
	const r = spawnSync(process.execPath, [SOURCE, ...args], { encoding: "utf8", cwd });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function runFile(file, args) {
	const r = spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function renderAssembled() {
	const r = renderPipatchAssembly();
	return { status: r.status, stderr: r.stderr, text: r.bytes?.toString("utf8") ?? "" };
}

export function pipatchTree(t) {
	const dir = mkdtempSync(join(tmpdir(), "pipatch-"));
	cpTree(FIXTURE, dir, { recursive: true });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

export function patched(dir, rel) {
	return readFileSync(join(dir, "dist", rel), "utf8");
}
