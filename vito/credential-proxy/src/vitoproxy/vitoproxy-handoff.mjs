import { closeSync, fstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { HANDOFF_CHANNELS, REFUSED_HANDOFF_CHANNELS, VitoProxyError } from "./vitoproxy-shared.mjs";
import { parseGrants } from "./vitoproxy-policy.mjs";

function parseText(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new VitoProxyError("handoff is not valid JSON — only renderHandoff writes it, so start the run again for a fresh one");
  }
  return parseGrants(doc.grants);
}

function readTmpfs(path) {
  const fd = openSync(path, "r");
  try {
    const mode = fstatSync(fd).mode & 0o777;
    if (mode !== 0o600) throw new VitoProxyError(`handoff file ${path} has mode ${mode.toString(8)}, not 600`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}

export function loadHandoff({ channel, stdinText, path }) {
  if (REFUSED_HANDOFF_CHANNELS.includes(channel)) throw new VitoProxyError(`handoff by ${channel} is refused`);
  if (!HANDOFF_CHANNELS.includes(channel)) throw new VitoProxyError(`unknown handoff channel ${channel}`);
  if (channel === "stdin") return parseText(stdinText ?? "");
  return parseText(readTmpfs(path));
}

export function renderHandoff(grants) {
  return JSON.stringify({ grants: grants.map(({ name, value, hosts, header, scheme }) => ({ name, value, hosts, header, scheme })) });
}
