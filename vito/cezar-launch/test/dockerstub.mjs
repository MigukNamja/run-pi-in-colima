import { proxySourcesDigest } from "../src/cezarlaunch/cezarlaunch-inputs.mjs";
import { sourcesDigest } from "../../cezar-image/src/cezarimage/cezarimage-sources.mjs";

export const imageReply = (args, label) => (String(args[3] ?? "").includes("vito-proxy.sources") ? `${proxySourcesDigest()}\n` : String(args[3] ?? "").includes("sources") ? `${sourcesDigest()}\n` : `${label}\n`);
export const is = (args, a, b) => args[0] === a && args[1] === b;
export const inspects = (args, needle) => args[0] === "inspect" && String(args.at(-1)).includes(needle);
export const answer = (rules, args) => (rules.find(([hit]) => hit(args)) ?? [0, () => ""])[1](args);
