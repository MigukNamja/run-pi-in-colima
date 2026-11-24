import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

export function renderPipatchAssembly() {
	const dir = mkdtempSync(join(tmpdir(), "pipatch-assembly-"));
	mkdirSync(join(dir, ".sandcastle"), { recursive: true });
	try {
		const r = spawnSync(
			"bash",
			["-c", 'SCRIPT_DIR="$1" && source "$2" && render_pipatch_assembled', "bash", join(ROOT, "bin"), join(ROOT, "bin", "lib", "slice", "pipatchrender.sh")],
			{ cwd: dir, encoding: "utf8" },
		);
		const bytes = r.status === 0 ? readFileSync(join(dir, ".sandcastle", "pipatch.mjs")) : null;
		return { status: r.status, stderr: r.stderr, bytes };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
