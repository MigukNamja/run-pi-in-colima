import assert from "node:assert";
import { createHash } from "node:crypto";
import { ProxyConfigError } from "./proxylifecycle-shared.mjs";
import { dockerOut } from "./proxylifecycle-docker.mjs";

function tarOctalField(header, start, end) {
  assert(Buffer.isBuffer(header) && start >= 0 && end <= header.length, `an octal field is read inside a header block (span ${JSON.stringify([start, end])} of a ${Buffer.isBuffer(header) ? header.length : typeof header}-byte block)`);
  const value = parseInt(header.toString("ascii", start, end).replace(/\0.*$/, "").trim() || "0", 8);
  assert(Number.isNaN(value) || (Number.isInteger(value) && value >= 0), `an octal field parses to a non-negative whole number or to unreadable (span ${JSON.stringify([start, end])} read as ${JSON.stringify(value)})`);
  return value;
}

function tarHeaderFields(header) {
  assert(Buffer.isBuffer(header) && header.length >= 512, `a tar header is a full 512-byte block (got ${Buffer.isBuffer(header) ? header.length : typeof header} bytes)`);
  const fields = {
    size: parseInt(header.toString("ascii", 124, 136).replace(/\0.*$/, "").trim(), 8),
    type: header.toString("ascii", 156, 157),
    name: header.toString("utf8", 0, 100).replace(/\0.*$/, ""),
    mode: tarOctalField(header, 100, 108),
    uid: tarOctalField(header, 108, 116),
    gid: tarOctalField(header, 116, 124),
  };
  assert(fields.mode >= 0 && fields.uid >= 0 && fields.gid >= 0, `the owner fields of a header parse as non-negative octal values (entry ${JSON.stringify(fields.name)} read mode ${JSON.stringify(fields.mode)}, uid ${JSON.stringify(fields.uid)}, gid ${JSON.stringify(fields.gid)})`);
  assert(Number.isNaN(fields.size) || fields.size >= 0, `a header's size field is a non-negative byte count or unreadable (entry ${JSON.stringify(fields.name)} read size ${JSON.stringify(fields.size)})`);
  return fields;
}

function tarSizeIsUsable(size) {
  const usable = Number.isFinite(size) && size >= 0;
  assert(!usable || Number.isInteger(size), `a usable tar size is a whole byte count (got ${JSON.stringify(size)})`);
  assert(!usable || size <= Number.MAX_SAFE_INTEGER, `a usable tar size fits an exact byte count the walker can step over (got ${JSON.stringify(size)} against ${Number.MAX_SAFE_INTEGER})`);
  return usable;
}

function isTarFileTypeEntry(type) {
  assert(typeof type === "string" && type.length <= 1, `the tar type flag arrives as one header byte (got ${JSON.stringify(type)})`);
  const regular = type === "0" || type === "\0";
  assert(!regular || type.charCodeAt(0) === 48 || type.charCodeAt(0) === 0, `a regular-file verdict rests on the ASCII zero or the NUL flag, never on another entry type (flag ${JSON.stringify(type)} reads code ${JSON.stringify(type.charCodeAt(0))})`);
  return regular;
}

function isTarConfigEntryName(name) {
  assert(name.length > 0, `a tar entry name arrives as a path, not an empty header field (got ${JSON.stringify(name)})`);
  const match = name === "haproxy.cfg" || name.endsWith("/haproxy.cfg");
  assert(!match || name.split("/").at(-1) === "haproxy.cfg", `a matching entry is the basename haproxy.cfg, not a longer name that merely ends with it (${JSON.stringify(name)} has basename ${JSON.stringify(name.split("/").at(-1))})`);
  return match;
}

function isTarConfigEntry(type, name) {
  const isConfig = isTarFileTypeEntry(type) && isTarConfigEntryName(name);
  assert(!isConfig || type.charCodeAt(0) === 48 || type.charCodeAt(0) === 0, `a config entry is a regular file, never a symlink, a directory or a device (entry ${JSON.stringify(name)} carries type flag ${JSON.stringify(type)})`);
  assert(!isConfig || name.split("/").at(-1) === "haproxy.cfg", `a config entry is the haproxy config itself, not a longer name that merely ends with it (entry ${JSON.stringify(name)} has basename ${JSON.stringify(name.split("/").at(-1))})`);
  return isConfig;
}

function tarEntrySha256(buf) {
  assert(Buffer.isBuffer(buf), `the tar stream arrives as a buffer the walker can slice (got ${typeof buf})`);
  let off = 0;
  let result;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.toString("ascii", 257, 262) !== "ustar") return result;
    const fields = tarHeaderFields(header);
    if (!tarSizeIsUsable(fields.size)) return result;
    const dataEnd = off + 512 + fields.size;
    if (dataEnd > buf.length) return result;
    if (!result && isTarConfigEntry(fields.type, fields.name)) {
      result = {
        name: fields.name,
        bytes: fields.size,
        mode: fields.mode,
        uid: fields.uid,
        gid: fields.gid,
        sha: createHash("sha256").update(buf.subarray(off + 512, dataEnd)).digest("hex"),
      };
      assert(result.bytes >= 0 && result.sha.length === 64, `a found config entry carries its byte count and a sha256 hex digest (entry ${JSON.stringify(result.name)} read ${JSON.stringify(result.bytes)} bytes and digest length ${result.sha.length})`);
    }
    off = dataEnd + ((512 - (fields.size % 512)) % 512);
  }
  return result;
}

export function verifyCopiedConfig(runDocker, containerName, cfgText) {
  assert(containerName.length > 0 && cfgText.length > 0, `the verification copies a named container's config against generated text (got container ${JSON.stringify(containerName)} and ${cfgText.length} generated bytes)`);
  assert(typeof runDocker === "function", `verifyCopiedConfig asks ${typeof runDocker} to cp the config back out of the container, and every caller hands it the docker runner that surfaces a failing cp`);
  const tarText = runDocker(["cp", `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`, "-"]);
  assert(typeof tarText === "string", `the docker cp capture arrives as ${typeof tarText}, and tarEntrySha256 reads the config's bytes out of this tar text`);
  const entry = tarEntrySha256(Buffer.from(tarText, "latin1"));
  if (!entry || entry.sha !== createHash("sha256").update(cfgText).digest("hex")) {
    throw new ProxyConfigError(`config copy verification failed: bytes inside ${containerName} do not match the generated config (container ${entry ? `${entry.name}: ${entry.bytes} bytes` : "tar stream unreadable"})`);
  }
  if ((entry.mode & 0o004) !== 0o004) {
    throw new ProxyConfigError(`config copy inside ${containerName} is not other-readable (mode ${entry.mode ? entry.mode.toString(8) : "?"}, uid ${entry.uid}, gid ${entry.gid}) — the image runs haproxy as a non-root user; regenerate rather than hand-patch`);
  }
}

export async function describeFailedStart(runDocker, containerName, configDir, verdict, imageRef) {
  assert(containerName.length > 0, `the post-mortem describes a named container (got ${JSON.stringify(containerName)})`);
  const probe = (label, fn) => {
    assert(label.length > 0, `a probe line names what it probed (container ${JSON.stringify(containerName)} carried an unnamed probe)`);
    let out;
    try {
      out = fn();
    } catch (e) {
      return `${label}: UNREADABLE (${String(e.message).split("\n")[0]})`;
    }
    assert(typeof out === "string", "a probe yields text for the post-mortem even when the probe ran");
    return out;
  };
  const cfgProof = probe("config inside container", () => {
    const tarText = runDocker(["cp", `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`, "-"]);
    const entry = tarEntrySha256(Buffer.from(tarText, "latin1"));
    if (!entry) return "config inside container: tar stream unreadable";
    return `config inside container: ${entry.name} ${entry.bytes} bytes mode=${entry.mode ? entry.mode.toString(8) : "?"} uid=${entry.uid} gid=${entry.gid}`;
  });
  const argvProof = probe("container argv", () => dockerOut(runDocker, ["inspect", "-f", "entrypoint={{json .Config.Entrypoint}} cmd={{json .Config.Cmd}}", containerName]).trim());
  const imageUser = probe("image", () => dockerOut(runDocker, ["inspect", "-f", "image={{.RepoTags}} user='{{.Config.User}}' entrypoint={{json .Config.Entrypoint}}", imageRef]).trim());
  const events = probe("docker events", () => dockerOut(runDocker, ["events", "--filter", `container=${containerName}`, "--since", `${Math.floor(Date.now() / 1000) - 600}`, "--until", `${Math.floor(Date.now() / 1000)}`]));
  const report = `sidecar ${containerName} did not stay up (state: ${verdict.state || "unknown"}) — haproxy logs:\n${verdict.logs}\n${cfgProof}\n${argvProof}\n${imageUser}\ndocker events:\n${events}\ncontainer and network left in place for post-mortem — the age-gated reaper (node .sandcastle/proxylifecycle.mjs reap) collects them`;
  assert(report.includes(containerName) && report.includes(String(verdict.logs)), `the post-mortem names the container and carries the logs it failed with (container ${JSON.stringify(containerName)} and ${JSON.stringify(verdict.logs)} missing from the ${report.length}-byte report)`);
  return report;
}
