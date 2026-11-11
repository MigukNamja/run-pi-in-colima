import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const OUTCOME_LOG_NAME = "advisor-outcomes.jsonl";
const SALT_NAME = "advisor-outcomes-salt";
const MAX_LOG_BYTES = 1_048_576;

export const outcomeLogPath = (): string => join(getAgentDir(), OUTCOME_LOG_NAME);

const saltPath = (): string => join(getAgentDir(), SALT_NAME);

export const loadOutcomeSalt = (): Buffer => {
	const path = saltPath();
	mkdirSync(getAgentDir(), { recursive: true });
	const fresh = randomBytes(32);
	const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}`;
	writeFileSync(temp, fresh);
	try {
		linkSync(temp, path);
		return fresh;
	} catch {
		if (existsSync(path)) return readFileSync(path);
		throw new Error(`Cannot read or create the outcome salt at ${path}.`);
	} finally {
		rmSync(temp, { force: true });
	}
};

const truncateIfNeeded = (path: string): void => {
	try {
		if (statSync(path).size <= MAX_LOG_BYTES) return;
		const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).slice(-1000);
		writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
	} catch {
		return;
	}
};

export type OutcomeRecord = {
	adoption: string;
	validationStatus: string;
	advice: string;
	trigger: string;
};

export const appendOutcome = (record: OutcomeRecord): string => {
	const salt = loadOutcomeSalt();
	const adviceHash = createHmac("sha256", salt).update(record.advice, "utf8").digest("hex").slice(0, 16);
	const entry = {
		adoption: record.adoption,
		adviceHash,
		timestamp: new Date().toISOString(),
		trigger: record.trigger,
		v: 1,
		validationStatus: record.validationStatus,
	};
	const path = outcomeLogPath();
	mkdirSync(getAgentDir(), { recursive: true });
	truncateIfNeeded(path);
	appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
	return path;
};

export const describeLogPath = (path: string): string =>
	path.startsWith(homedir() + "/") ? `~${path.slice(homedir().length)}` : path;
