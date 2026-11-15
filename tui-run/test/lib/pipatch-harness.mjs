import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const SOURCE = join(ROOT, "tui-run", "src", "pipatch.mjs");
export const RENDERED = join(ROOT, ".sandcastle", "pipatch.mjs");
export const FIXTURE = join(ROOT, "test", "fixtures", "pipatch-tree");
export const TEMPLATE = join(ROOT, "bin", "lib", "tpl", "Dockerfile.tpl");

export function run(args, cwd) {
	const r = spawnSync(process.execPath, [SOURCE, ...args], { encoding: "utf8", cwd });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function tree(t) {
	const dir = mkdtempSync(join(tmpdir(), "pipatch-"));
	cpSync(FIXTURE, dir, { recursive: true });
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

export function patched(dir, rel) {
	return readFileSync(join(dir, "dist", rel), "utf8");
}
