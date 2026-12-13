import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

export function renderPipatchAssembly() {
	const lib = join(ROOT, "bin", "lib", "slice", "pipatchrender.sh");
	assert(existsSync(lib), `renderPipatchAssembly sourced ${JSON.stringify(lib)} into a bash shell to reach render_pipatch_assembled, and sourcing a path that is not there exits non-zero with a message about the file rather than about the assembly — the caller reads a failed render as a broken template`);
	const dir = mkdtempSync(join(tmpdir(), "pipatch-assembly-"));
	mkdirSync(join(dir, ".sandcastle"), { recursive: true });
	try {
		const r = spawnSync(
			"bash",
			["-c", 'SCRIPT_DIR="$1" && source "$2" && render_pipatch_assembled', "bash", join(ROOT, "bin"), join(ROOT, "bin", "lib", "slice", "pipatchrender.sh")],
			{ cwd: dir, encoding: "utf8" },
		);
		const bytes = r.status === 0 ? readFileSync(join(dir, ".sandcastle", "pipatch.mjs")) : null;
		assert(r.status !== 0 || bytes.length > 0, `renderPipatchAssembly ran the pipatch render and bash exited ${JSON.stringify(r.status)}, and the caller renders whatever bytes come back — an empty assembly file renders to nothing at all, so a green run would have proved nothing`);
		return { status: r.status, stderr: r.stderr, bytes };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
