import { createHash } from "node:crypto";
import { ProxyConfigError } from "./proxylifecycle-shared.mjs";
import { dockerOut } from "./proxylifecycle-docker.mjs";

function tarOctalField(header, start, end) {
  return parseInt(header.toString("ascii", start, end).replace(/\0.*$/, "").trim() || "0", 8);
}

function tarHeaderFields(header) {
  return {
    size: parseInt(header.toString("ascii", 124, 136).replace(/\0.*$/, "").trim(), 8),
    type: header.toString("ascii", 156, 157),
    name: header.toString("utf8", 0, 100).replace(/\0.*$/, ""),
    mode: tarOctalField(header, 100, 108),
    uid: tarOctalField(header, 108, 116),
    gid: tarOctalField(header, 116, 124),
  };
}

function tarSizeIsUsable(size) {
  return Number.isFinite(size) && size >= 0;
}

function isTarFileTypeEntry(type) {
  return type === "0" || type === "\0";
}

function isTarConfigEntryName(name) {
  return name === "haproxy.cfg" || name.endsWith("/haproxy.cfg");
}

function isTarConfigEntry(type, name) {
  return isTarFileTypeEntry(type) && isTarConfigEntryName(name);
}

function tarEntrySha256(buf) {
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
    }
    off = dataEnd + ((512 - (fields.size % 512)) % 512);
  }
  return result;
}

export function verifyCopiedConfig(runDocker, containerName, cfgText) {
  const tarText = runDocker(["cp", `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`, "-"]);
  const entry = tarEntrySha256(Buffer.from(tarText, "latin1"));
  if (!entry || entry.sha !== createHash("sha256").update(cfgText).digest("hex")) {
    throw new ProxyConfigError(`config copy verification failed: bytes inside ${containerName} do not match the generated config (container ${entry ? `${entry.name}: ${entry.bytes} bytes` : "tar stream unreadable"})`);
  }
  if ((entry.mode & 0o004) !== 0o004) {
    throw new ProxyConfigError(`config copy inside ${containerName} is not other-readable (mode ${entry.mode ? entry.mode.toString(8) : "?"}, uid ${entry.uid}, gid ${entry.gid}) — the image runs haproxy as a non-root user; regenerate rather than hand-patch`);
  }
}

export async function describeFailedStart(runDocker, containerName, configDir, verdict, imageRef) {
  const probe = (label, fn) => {
    try {
      return fn();
    } catch (e) {
      return `${label}: UNREADABLE (${String(e.message).split("\n")[0]})`;
    }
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
  return `sidecar ${containerName} did not stay up (state: ${verdict.state || "unknown"}) — haproxy logs:\n${verdict.logs}\n${cfgProof}\n${argvProof}\n${imageUser}\ndocker events:\n${events}\ncontainer and network left in place for post-mortem — the age-gated reaper (node .sandcastle/proxylifecycle.mjs reap) collects them`;
}
