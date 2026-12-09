import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import run, { type Options } from "./onedit/run.ts";
import settle, { type SettleOptions } from "./onedit/settle.ts";

export function createOnedit(pi: ExtensionAPI, options: Options & { settle?: SettleOptions }) {
	settle(pi, options.settle);
	return run(pi, options);
}

export default function (pi: ExtensionAPI) {
	settle(pi);
	return run(pi);
}
