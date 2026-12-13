import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const NOTE_CAP = 8000;
export const FULL_LIST = join("tmp", "onedit-findings.txt");
const LEAD = "on-edit checks found problems in what you just changed; fix them now, the gate refuses them later:";

export type Kept = { text: string; kept: number; total: number };

export function capFindings(found: string, cap: number): Kept {
	const lines = found.split("\n");
	if (found.length <= cap) return { text: found, kept: lines.length, total: lines.length };
	const keep: string[] = [];
	let used = 0;
	for (const line of lines) {
		if (used + line.length + 1 > cap) break;
		keep.push(line);
		used += line.length + 1;
	}
	return { text: keep.join("\n"), kept: keep.length, total: lines.length };
}

function save(cwd: string, found: string): boolean {
	try {
		mkdirSync(join(cwd, "tmp"), { recursive: true });
		writeFileSync(join(cwd, FULL_LIST), found);
		return true;
	} catch (error) {
		console.error(`onedit: the full findings list could not be written to ${FULL_LIST} (${error})`);
		return false;
	}
}

export function noteText(cwd: string, found: string, cap: number = NOTE_CAP): string {
	const kept = capFindings(found, cap);
	const note = `\n\n${LEAD}\n${kept.text}`;
	if (kept.kept === kept.total) return note;
	const withheld = kept.total - kept.kept;
	const where = save(cwd, found) ? `the full list is in ${FULL_LIST}` : "the full list could not be written";
	return `${note}\nthe note is capped at ${cap} characters: ${withheld} of ${kept.total} finding lines are not shown, ${where}`;
}