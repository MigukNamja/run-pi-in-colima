import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HAPROXY_IMAGE, HAPROXY_MIN_VERSION, ProxyConfigError, parseEnvText } from "./proxylifecycle-shared.mjs";

function haproxyVersionText(tool, pathOverride) {
  assert(tool === "docker" || tool === "haproxy", `the version probe names a known validation tool (got ${JSON.stringify(tool)})`);
  assert(pathOverride === undefined || (typeof pathOverride === "string" && pathOverride.length > 0), `a PATH override is a non-empty string or absent (got ${JSON.stringify(pathOverride)})`);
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
  assert(Number.isFinite(minMajor) && Number.isFinite(minMinor), `the ${JSON.stringify(HAPROXY_MIN_VERSION)} minimum-version floor parses to numbers (read major ${JSON.stringify(minMajor)}, minor ${JSON.stringify(minMinor)})`);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const verdict = major > minMajor || (major === minMajor && minor >= minMinor);
  assert(!verdict || major >= minMajor, `a passing haproxy version is at or above the ${String(minMajor)} minimum major (found ${JSON.stringify([major, minor])} against the ${JSON.stringify(HAPROXY_MIN_VERSION)} floor)`);
  assert(!verdict || /version\s+/i.test(versionText ?? ""), `a passing haproxy verdict comes from a version line in the text (the probe read ${JSON.stringify(versionText)})`);
  return verdict;
}

function redactExpandedValues(text, envMap) {
  assert(typeof envMap === "object" && envMap !== null, `the redactor judges a map of env values (got ${typeof envMap}) — pass the map parseEnvText read from opts.envFile, or {} when the run has no env file`);
  let out = text ?? "";
  for (const [name, value] of Object.entries(envMap)) {
    if (typeof value === "string" && value.length >= 8) {
      out = out.split(value).join(`<redacted:${name}>`);
    }
  }
  assert(
    Object.values(envMap).every((v) => typeof v !== "string" || v.length < 8 || !out.includes(v)),
    "no long env value survives redaction — a value of 8 characters or more the text still carries is a secret about to reach the operator; check the env map's values and the config text it was built from",
  );
  return out;
}

function envWithOptionalPath(pathOverride) {
  assert(pathOverride === undefined || (typeof pathOverride === "string" && pathOverride.length > 0), `a PATH override is a non-empty string or absent (the child would run with PATH ${JSON.stringify(pathOverride)})`);
  const env = pathOverride !== undefined ? { ...process.env, PATH: pathOverride } : process.env;
  assert(pathOverride === undefined ? env === process.env : env.PATH === pathOverride, "the child env carries the override, or the ambient env passes through");
  return env;
}

function certifiedVersion(versionText) {
  assert(typeof versionText === "string", `the certified version is read from version text (got ${JSON.stringify(versionText)})`);
  const version = (/version\s+([^\s,]+)/i.exec(versionText) ?? ["", "?"])[1];
  assert(version === "?" || /version\s+/i.test(versionText), `a concrete certified version comes from a version match in the text (the probe read ${JSON.stringify(versionText)} and yielded ${JSON.stringify(version)})`);
  return version;
}

function validateWithLocalHaproxy(configText, opts, localVersion) {
  assert(typeof configText === "string" && configText.length > 0, `the local validation certifies a non-empty generated config (got ${typeof configText} of ${typeof configText === "string" ? configText.length : "-"} characters)`);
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
  const result = { tool: "haproxy", version: certifiedVersion(localVersion) };
  assert(result.version.length > 0, `the local certification names the haproxy version that validated the config (the ${JSON.stringify(localVersion)} probe yielded ${JSON.stringify(result.version)})`);
  return result;
}

function validateWithDocker(configText, opts, dockerVersion) {
  assert(typeof configText === "string" && configText.length > 0, `the docker validation certifies a non-empty generated config (got ${typeof configText} of ${typeof configText === "string" ? configText.length : "-"} characters)`);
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
  const result = { tool: "docker", version: certifiedVersion(dockerVersion) };
  assert(result.version.length > 0, `the docker certification names the ${HAPROXY_IMAGE} image haproxy version that validated the config (the ${JSON.stringify(dockerVersion)} probe yielded ${JSON.stringify(result.version)})`);
  return result;
}

export function haproxyValidate(configText, opts = {}) {
  assert(typeof opts === "object" && opts !== null, `haproxyValidate needs an options object (got ${JSON.stringify(opts)})`);
  const pathOverride = opts.path;
  const localVersion = haproxyVersionText("haproxy", pathOverride);
  let result;
  if (localVersion !== undefined) {
    result = validateWithLocalHaproxy(configText, opts, localVersion);
  } else {
    const dockerVersion = haproxyVersionText("docker", pathOverride);
    if (dockerVersion === undefined) {
      throw new ProxyConfigError("cannot validate the proxy config: no haproxy on PATH and docker unavailable — install haproxy (brew install haproxy) or start colima, then re-run validate (validate is an explicit acceptance step; the launcher preflight never needs it)");
    }
    result = validateWithDocker(configText, opts, dockerVersion);
  }
  assert(["haproxy", "docker"].includes(result.tool), `a validated config names the tool that certified it (certified by ${JSON.stringify(result.tool)})`);
  return result;
}
