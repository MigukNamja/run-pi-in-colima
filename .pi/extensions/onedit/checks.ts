import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type Exec = (command: string, args: string[], options?: { cwd?: string; signal?: AbortSignal; timeout?: number }) => Promise<{ stdout?: string; stderr?: string; code?: number }>;
export type CheckInput = { cwd: string; files: string[]; exec: Exec; signal: AbortSignal };
export type Check = { name: string; run: (input: CheckInput) => Promise<string> };

const TOOLS = resolve(dirname(new URL(import.meta.url).pathname), "..", "..", "..");

type Finding = { path: string; line: number; rule: string; message: string; fix: string; severity: string; classification?: string };

function findingsOf(r: { stdout?: string }): Finding[] {
	let report: unknown;
	try {
		report = JSON.parse(r.stdout ?? "null");
	} catch {
		return [];
	}
	if (Array.isArray(report)) return report as Finding[];
	if (report && typeof report === "object" && Array.isArray((report as { findings?: unknown }).findings)) return (report as { findings: Finding[] }).findings;
	return [];
}

async function forkPoint({ cwd, exec, signal }: CheckInput): Promise<string> {
	if (process.env.VERIFY_BASE) return process.env.VERIFY_BASE;
	const pinned = join(cwd, "tmp", "fork.sha");
	if (existsSync(pinned)) return readFileSync(pinned, "utf8").trim();
	for (const upstream of ["origin/main", "main"]) {
		const r = await exec("git", ["merge-base", "HEAD", upstream], { cwd, signal });
		if (r.code === 0 && r.stdout?.trim()) return r.stdout.trim();
	}
	return "HEAD";
}

const comments: Check = {
	name: "comments",
	run: async (i) => (await i.exec("node", [join(TOOLS, "comment-gate/src/nocomments.mjs"), "check", ...i.files], { cwd: i.cwd, signal: i.signal })).stdout ?? "",
};

const complexity: Check = {
	name: "complexity",
	run: async (i) => {
		const base = await forkPoint(i);
		return (await i.exec("python3", [join(TOOLS, "scanners/src/ccnfile.py"), i.cwd, base, ...i.files], { cwd: i.cwd, signal: i.signal })).stdout ?? "";
	},
};

const secrets: Check = {
	name: "secrets",
	run: async (i) => {
		const config = existsSync(join(i.cwd, ".gitleaks.toml")) ? ["--config", ".gitleaks.toml"] : [];
		const leaked: string[] = [];
		await Promise.all(i.files.map(async (file) => {
			const r = await i.exec("gitleaks", ["dir", "--redact", "--no-banner", "--no-color", ...config, file], { cwd: i.cwd, signal: i.signal });
			if (r.code === 1) leaked.push(`${file}: a secret-shaped string (run gitleaks dir ${file})`);
		}));
		return leaked.join("\n");
	},
};

const zanity: Check = {
	name: "zanity",
	run: async (i) => {
		const ask = (flags: string[]) => i.exec("zanity", ["check", ".", ...flags, "--json", "--page-size", "10000"], { cwd: i.cwd, signal: i.signal });
		const [errors, backlog] = await Promise.all([
			ask(["--production", "--fail-on", "error"]),
			existsSync(join(i.cwd, ".zanity-baseline.json")) ? ask(["--baseline", ".zanity-baseline.json", "--new-only", "--fail-on", "warning"]) : Promise.resolve(undefined),
		]);
		const want = new Set(i.files);
		const lines: string[] = [];
		const render = (f: { path: string; line: number; rule: string; message: string; fix: string }) => `${f.path}:${f.line} ${f.rule}: ${f.message}\n  fix: ${f.fix}`;
		for (const f of findingsOf(errors)) {
			if (f.severity === "error") lines.push(render(f));
		}
		if (backlog) {
			for (const f of findingsOf(backlog)) {
				if (f.classification === "new" && want.has(f.path)) lines.push(render(f));
			}
		}
		return lines.join("\n");
	},
};

export const CHECKS: Check[] = [comments, complexity, secrets, zanity];
