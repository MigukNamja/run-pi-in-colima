import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "pimirror.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

function libVar(name) {
	const m = readFileSync(LIB, "utf8").match(new RegExp(`${name}="([^"]+)"`));
	return m ? readFileSync(resolve(ROOT, m[1])) : null;
}

function payloadsFor(tpl) {
	const pipatch = libVar("PIMIRROR_DOCKERFILE_PAYLOAD");
	const ghfetch = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS");
	const gitcred = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED");
	if (tpl === "Dockerfile.tpl") {
		const tstrial = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_TS_TRIAL");
		const hold = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_HOLD");
		const piwork = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_PIWORK");
		const gitleaksRun = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS_RUN");
		return [pipatch, ghfetch, gitcred, tstrial, hold, piwork, gitleaksRun].filter(Boolean);
	}
	if (tpl === "Dockerfile.afk.tpl") return [ghfetch, gitcred].filter(Boolean);
	return [];
}

export function tplSha(tpl) {
	const template = readFileSync(resolve(TPL_DIR, tpl));
	const payloads = payloadsFor(tpl);
	return createHash("sha256")
		.update(payloads.length ? Buffer.concat([template, ...payloads]) : template)
		.digest("hex");
}
