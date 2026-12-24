
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { subagentTool } from "./tool.ts";

export default function (pi: ExtensionAPI) {
	pi.registerTool(subagentTool());
}
