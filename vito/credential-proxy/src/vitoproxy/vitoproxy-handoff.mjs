import assert from "node:assert/strict";
import { closeSync, fstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { HANDOFF_CHANNELS, REFUSED_HANDOFF_CHANNELS, VitoProxyError } from "./vitoproxy-shared.mjs";
import { parseGrants } from "./vitoproxy-policy.mjs";

function parseText(text) {
  assert(typeof text === "string", `parseText reads ${typeof text}, and only the tmpfs file or the stdin a handoff arrived on reaches it as text`);
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new VitoProxyError("handoff is not valid JSON — only renderHandoff writes it, so start the run again for a fresh one");
  }
  assert(typeof doc === "object", `parseText parsed a ${typeof doc} out of the handoff, and a handoff that is not an object holds no grants list for parseGrants`);
  return parseGrants(doc.grants);
}

function readTmpfs(path) {
  assert(typeof path === "string", `readTmpfs opens ${typeof path}, and loadHandoff hands it the tmpfs path the handoff's channel carries`);
  const fd = openSync(path, "r");
  try {
    const mode = fstatSync(fd).mode & 0o777;
    assert(fd >= 0, `readTmpfs opened the handoff on descriptor ${fd}, and a file it could not even open is not one the proxy serves`);
    if (mode !== 0o600) throw new VitoProxyError(`handoff file ${path} has mode ${mode.toString(8)}, not 600`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}

export function loadHandoff({ channel, stdinText, path }) {
  assert(typeof channel === "string", `loadHandoff reads the handoff off ${typeof channel}, and callers name the channel it arrives on`);
  if (REFUSED_HANDOFF_CHANNELS.includes(channel)) throw new VitoProxyError(`handoff by ${channel} is refused`);
  if (!HANDOFF_CHANNELS.includes(channel)) throw new VitoProxyError(`unknown handoff channel ${channel}`);
  if (channel === "stdin") return parseText(stdinText ?? "");
  assert(typeof path === "string", `loadHandoff reads the tmpfs channel from ${typeof path}, and the channel carries the path its handoff file sits at`);
  return parseText(readTmpfs(path));
}

export function renderHandoff(grants) {
  assert(Array.isArray(grants), `renderHandoff renders ${typeof grants}, and startProxy hands it the grants resolved for this run`);
  const rendered = grants.map(({ name, value, hosts, header, scheme, repo }) => ({ name, value, hosts, header, scheme, ...(repo === undefined || repo === null ? {} : { repo }) }));
  assert(rendered.every((g) => !Object.hasOwn(g, "repo") || g.repo !== null), `renderHandoff rendered a grant carrying a null repo binding, and a rendered null would read as unbound to any repo, letting a secret scoped to one repo inject into any`);
  const text = JSON.stringify({ grants: rendered });
  assert(JSON.parse(text).grants.length === grants.length, `renderHandoff rendered ${JSON.parse(text).grants.length} of ${grants.length} grants, and a handoff that drops one would serve a run with a secret it cannot inject`);
  return text;
}
