import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CHECKED = /\.(mjs|cjs|js|ts|mts|sh|py|json)$/;
const SKIP = /^(\.scratch|tmp|node_modules|\.sandcastle|\.ai|\.node_modules\.provision\.[^/]+)\//;

function digest(path: string): string | undefined {
	try {
		if (!statSync(path).isFile()) return undefined;
		return createHash("sha1").update(readFileSync(path)).digest("hex");
	} catch {
		return undefined;
	}
}

export function dirtyPaths(porcelain: string): string[] {
	const fields = porcelain.split("\0");
	const out: string[] = [];
	for (let i = 0; i < fields.length; i++) {
		const entry = fields[i];
		if (entry.length <= 3) continue;
		const renamed = entry[0] === "R" || entry[0] === "C";
		if (renamed) i++;
		if (entry[0] === "D" || entry[1] === "D") continue;
		const path = entry.slice(3);
		if (CHECKED.test(path) && !SKIP.test(path)) out.push(path);
	}
	return out;
}

export class Seen {
	private hashes = new Map<string, string>();

	update(cwd: string, porcelain: string): string[] {
		const changed: string[] = [];
		for (const path of dirtyPaths(porcelain)) {
			const hash = digest(join(cwd, path));
			if (!hash || this.hashes.get(path) === hash) continue;
			this.hashes.set(path, hash);
			changed.push(path);
		}
		return changed;
	}
}
