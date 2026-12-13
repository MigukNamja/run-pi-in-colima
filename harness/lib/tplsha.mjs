import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "image", "pimirror.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "slice", "tpl");

function libVar(name) {
	assert(name?.length > 0, `libVar read the value of ${JSON.stringify(name)} out of ${JSON.stringify(LIB)}, and that name is interpolated into the pattern it matches — an empty name matches the first assignment of any quoted value in the library and hashes the wrong payload`);
	const m = readFileSync(LIB, "utf8").match(new RegExp(`${name}="([^"]+)"`));
	assert(m === null || m[1]?.length > 0, `libVar read ${JSON.stringify(name)} out of ${JSON.stringify(LIB)} as ${JSON.stringify(m === null ? null : m[1])}, and an empty value resolves to the tree root — readFileSync then reads a directory and the payload hashed for the template is the tree itself`);
	return m ? readFileSync(resolve(ROOT, m[1])) : null;
}

const EPOCH = resolve(ROOT, "bin", "lib", "image", "pimirrorlib", "stampepoch");

function payloadsFor(tpl) {
	assert(tpl?.length > 0, `payloadsFor picked the payloads a ${JSON.stringify(tpl)} template is hashed with, and the name selects which of the library's payload variables count — an empty name matches no branch and hashes the template with none of its payloads`);
	assert(existsSync(EPOCH), `payloadsFor appends ${JSON.stringify(EPOCH)} to every template hash so a change to the stamp epoch invalidates the stamped image, and it is not there — readFileSync throws and the ship step reports a hash failure instead of a template change`);
	const ghfetch = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS");
	const gitcred = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITCRED");
	if (tpl === "Dockerfile.tpl") {
		const pipatch = libVar("PIMIRROR_DOCKERFILE_PAYLOAD");
		const hold = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_HOLD");
		const piwork = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_PIWORK");
		const gitleaksRun = libVar("PIMIRROR_DOCKERFILE_PAYLOAD_GITLEAKS_RUN");
		return [pipatch, ghfetch, gitcred, hold, piwork, gitleaksRun].filter(Boolean).concat(readFileSync(EPOCH));
	}
	if (tpl === "Dockerfile.afk.tpl") return [ghfetch, gitcred].filter(Boolean).concat(readFileSync(EPOCH));
	return [];
}

export function tplSha(tpl) {
	assert(tpl?.length > 0, `tplSha hashed ${JSON.stringify(tpl)} from ${JSON.stringify(TPL_DIR)}, and an empty name resolves to the directory itself — readFileSync then throws EISDIR and the ship step reports a hashing error rather than a missing template`);
	const template = readFileSync(resolve(TPL_DIR, tpl));
	const payloads = payloadsFor(tpl);
	const digest = createHash("sha256")
		.update(payloads.length ? Buffer.concat([template, ...payloads]) : template)
		.digest("hex");
	assert(/^[0-9a-f]{64}$/.test(digest), `tplSha hashed ${JSON.stringify(tpl)} into ${JSON.stringify(digest)}, and the value is written into the stamp the image build compares against — anything that is not a 64-character hex digest never matches a built image and every build re-hashes its payloads`);
	return digest;
}
