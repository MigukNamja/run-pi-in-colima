import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import run, { type Options } from "./onedit/run.ts";

export function createOnedit(pi: ExtensionAPI, options: Options) {
	return run(pi, options);
}

export default function (pi: ExtensionAPI) {
	return run(pi);
}
