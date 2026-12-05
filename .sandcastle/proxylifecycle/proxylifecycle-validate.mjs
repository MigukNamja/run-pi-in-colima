import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HAPROXY_IMAGE, HAPROXY_MIN_VERSION, ProxyConfigError, parseEnvText } from "./proxylifecycle-shared.mjs";

function haproxyVersionText(tool, pathOverride) {
  const cmd = tool === "docker" ? "docker" : "haproxy";
  const args = tool === "docker" ? ["run", "--rm", HAPROXY_IMAGE, "haproxy", "-v"] : ["-v"];
  const r = spawnSync(cmd, args, { encoding: "utf8", env: envWithOptionalPath(pathOverride) });
  if (r.error || r.status !== 0) return undefined;
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

function haproxyVersionAtLeast(versionText) {
  const m = /version\s+(\d+)\.(\d+)/i.exec(versionText ?? "");
  if (!m) return undefined;
  const [minMajor, minMinor] = HAPROXY_MIN_VERSION.split(".").map(Number);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

function redactExpandedValues(text, envMap) {
  let out = text ?? "";
  for (const [name, value] of Object.entries(envMap)) {
    if (typeof value === "string" && value.length >= 8) {
      out = out.split(value).join(`<redacted:${name}>`);
    }
  }
  return out;
}

function envWithOptionalPath(pathOverride) {
  return pathOverride !== undefined ? { ...process.env, PATH: pathOverride } : process.env;
}

function certifiedVersion(versionText) {
  return (/version\s+([^\s,]+)/i.exec(versionText) ?? ["", "?"])[1];
}

function validateWithLocalHaproxy(configText, opts, localVersion) {
  const parsed = haproxyVersionAtLeast(localVersion);
  if (parsed === undefined) {
    throw new ProxyConfigError(`could not read the local haproxy version — refusing to certify (normalize-uri needs >= ${HAPROXY_MIN_VERSION}); output was: ${localVersion.trim().split("\n")[0]}`);
  }
  if (parsed === false) {
    throw new ProxyConfigError(`local haproxy is too old for this config: found ${(/version\s+\S+/i.exec(localVersion) ?? ["unknown version"])[0]} — normalize-uri needs >= ${HAPROXY_MIN_VERSION}; upgrade haproxy or re-run validate with colima running so the pinned ${HAPROXY_IMAGE} image validates instead`);
  }
  const dir = mkdtempSync(join(tmpdir(), "rpi-proxy-validate-"));
  const file = join(dir, "haproxy.cfg");
  writeFileSync(file, configText, { mode: 0o600 });
  const extraEnv = opts.envFile ? parseEnvText(readFileSync(opts.envFile, "utf8")) : {};
  const r = spawnSync("haproxy", ["-c", "-f", file], { encoding: "utf8", env: { ...envWithOptionalPath(opts.path), ...extraEnv } });
  rmSync(dir, { recursive: true, force: true });
  if (r.status !== 0) {
    throw new ProxyConfigError(`haproxy -c rejected the generated config:\n${redactExpandedValues(`${(r.stdout ?? "")}${r.stderr ?? ""}`, extraEnv)}`);
  }
  return { tool: "haproxy", version: certifiedVersion(localVersion) };
}

function validateWithDocker(configText, opts, dockerVersion) {
  if (haproxyVersionAtLeast(dockerVersion) !== true) {
    throw new ProxyConfigError(`${HAPROXY_IMAGE} version unreadable or below the ${HAPROXY_MIN_VERSION} floor — pull a newer image or pin a newer tag; reported: ${dockerVersion.trim().split("\n")[0]}`);
  }
  const runArgs = ["run", "--rm", "-i", "--add-host", "host.docker.internal:host-gateway", ...(opts.addHostFlags ?? [])];
  if (opts.envFile) runArgs.push("--env-file", opts.envFile);
  runArgs.push(HAPROXY_IMAGE, "haproxy", "-c", "-f", "/dev/stdin");
  const r = spawnSync("docker", runArgs, { encoding: "utf8", input: configText, env: envWithOptionalPath(opts.path) });
  if (r.status !== 0) {
    const dockerEnv = opts.envFile ? parseEnvText(readFileSync(opts.envFile, "utf8")) : {};
    throw new ProxyConfigError(`haproxy -c (${HAPROXY_IMAGE}) rejected the generated config:\n${redactExpandedValues(`${(r.stdout ?? "")}${r.stderr ?? ""}`, dockerEnv)}`);
  }
  return { tool: "docker", version: certifiedVersion(dockerVersion) };
}

export function haproxyValidate(configText, opts = {}) {
  const pathOverride = opts.path;
  const localVersion = haproxyVersionText("haproxy", pathOverride);
  if (localVersion !== undefined) return validateWithLocalHaproxy(configText, opts, localVersion);
  const dockerVersion = haproxyVersionText("docker", pathOverride);
  if (dockerVersion !== undefined) return validateWithDocker(configText, opts, dockerVersion);
  throw new ProxyConfigError("cannot validate the proxy config: no haproxy on PATH and docker unavailable — install haproxy (brew install haproxy) or start colima, then re-run validate (validate is an explicit acceptance step; the launcher preflight never needs it)");
}
