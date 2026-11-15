import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import run from "./gitleaks-gate/run.ts";

export { BYPASSES, CREATES_COMMIT, CHERRY_PICK } from "./gitleaks-gate/run.ts";
export { classifyHookFailure, type FailureKind, type HookFailureVerdict } from "./gitleaks-gate/classify.ts";

export default function (pi: ExtensionAPI) {
	return run(pi);
}
