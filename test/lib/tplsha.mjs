import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const LIB = resolve(ROOT, "bin", "lib", "pimirror.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

function payloadFor(tpl) {
	const m = readFileSync(LIB, "utf8").match(/PIMIRROR_DOCKERFILE_PAYLOAD="([^"]+)"/);
	if (!m || tpl !== "Dockerfile.tpl") return null;
	return readFileSync(resolve(ROOT, m[1]));
}

export function tplSha(tpl) {
	const template = readFileSync(resolve(TPL_DIR, tpl));
	const payload = payloadFor(tpl);
	return createHash("sha256")
		.update(payload ? Buffer.concat([template, payload]) : template)
		.digest("hex");
}
