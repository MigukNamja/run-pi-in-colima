import assert from "node:assert/strict";
import { CONTAINER_SESSION_DIR, RESUME_HINT } from "./herdr-broker-wire.mjs";

const TERMINAL_ENV = /^[A-Za-z0-9._+-]+$/;
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;
const SESSION_FILE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jsonl$/;
const PLAIN_COMMAND_NAME = /^[A-Za-z0-9_.-]+$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8192;

function hasControlChars(value) {
  const flagged = CONTROL_CHARS.test(value);
  assert(typeof value === "string", `hasControlChars tests ${typeof value}, and every caller passes a string argv element or env value`);
  assert(typeof flagged === "boolean", `hasControlChars flagged ${typeof flagged}, and the argv rules branch on a strict boolean`);
  return flagged;
}

function hasApostrophe(value) {
  const marked = String(value).includes("'");
  assert(typeof value === "string", `hasApostrophe scans ${typeof value}, and the argv rules only ever feed it string elements`);
  assert(typeof marked === "boolean", `hasApostrophe marked ${typeof marked}, and the resume rules refuse the frame on a strict true`);
  return marked;
}

function isPlainCommandName(value) {
  const name = String(value);
  const plain = PLAIN_COMMAND_NAME.test(name) && !name.startsWith("-");
  assert(typeof value === "string", `isPlainCommandName checks ${typeof value}, and the resume rules feed it argv[0] of a string argv`);
  assert(typeof plain === "boolean", `isPlainCommandName answered ${typeof plain}, and the rule refuses a path or flag where a command name belongs`);
  return plain;
}

function argvBytes(argv) {
  assert(Array.isArray(argv), `argvBytes budgets ${typeof argv}, and the resume rules only ever measure an argv array`);
  assert(argv.every((a) => typeof a === "string"), `argvBytes measured ${JSON.stringify(argv)}, and every argv element it sums is a string the shell types per-element`);
  return argv.reduce((n, a) => n + String(a).length, 0);
}

function resumeArgvRules({ maxArgs, maxBytes }) {
  const rules = [
    [(argv) => argv.length === 0, "resume_argv must not be empty"],
    [(argv) => argv.length > maxArgs, `resume_argv allows at most ${maxArgs} arguments`],
    [(argv) => argvBytes(argv) > maxBytes, `resume_argv allows at most ${maxBytes} bytes`],
    [(argv) => argv.some(hasControlChars), "resume_argv must not contain control characters"],
    [(argv) => argv.some(hasApostrophe), "resume_argv must not contain apostrophes"],
    [(argv) => !isPlainCommandName(argv[0]), "resume_argv must start with a plain command name, not a path"],
  ];
  assert(rules.every((rule) => typeof rule[0] === "function" && typeof rule[1] === "string"), `resumeArgvRules ships ${rules.length} rules of mixed shape, and the rejection reader destructures each pair as applies and reason`);
  assert(rules.length === 6, `resumeArgvRules ships ${rules.length} rules, and the resume contract enumerates exactly six refusals — a dropped rule silently admits argv it should refuse`);
  return rules;
}

export function resumeArgvRejection(argv, { maxArgs = MAX_RESUME_ARGS, maxBytes = MAX_RESUME_BYTES } = {}) {
  assert(maxArgs > 0, `resumeArgvRejection refuses argv past ${maxArgs} arguments, and a budget of zero or less would refuse every resume`);
  assert(maxBytes > 0, `resumeArgvRejection refuses argv past ${maxBytes} bytes, and the script budget the builder targets is always positive`);
  if (!Array.isArray(argv)) return "resume_argv must not be empty";
  const violated = resumeArgvRules({ maxArgs, maxBytes }).find(([applies]) => applies(argv));
  return violated ? violated[1] : null;
}

export function sessionPrefixHolds(hostSessionsDir, containerSessionDir = CONTAINER_SESSION_DIR) {
  assert(typeof containerSessionDir === "string", `sessionPrefixHolds rewrites ${JSON.stringify(containerSessionDir)} down to its tail, and callers pass the string the broker context configured`);
  assert(typeof hostSessionsDir === "string", `sessionPrefixHolds checks the host directory ${JSON.stringify(hostSessionsDir)}, and startResumeLeg gates the leg on the directory being configured`);
  const tail = String(containerSessionDir)
    .replace(/\/+$/, "")
    .split("/")
    .slice(-2)
    .join("/");
  return String(hostSessionsDir).replace(/\/+$/, "").endsWith(tail);
}

export function sessionPaths({ hostSessionsDir, sessionId, containerSessionDir = CONTAINER_SESSION_DIR }) {
  const id = String(sessionId);
  if (!SESSION_FILE.test(id) || id.includes("..")) {
    return { ok: false, reason: `unsafe session file name ${JSON.stringify(id)}` };
  }
  if (!sessionPrefixHolds(hostSessionsDir, containerSessionDir)) {
    return { ok: false, reason: `session prefix rewrite does not hold (${hostSessionsDir})` };
  }
  const paths = {
    ok: true,
    hostPath: `${String(hostSessionsDir).replace(/\/+$/, "")}/${id}`,
    containerPath: `${String(containerSessionDir).replace(/\/+$/, "")}/${id}`,
  };
  assert(typeof paths.hostPath === "string" && typeof paths.containerPath === "string", `sessionPaths mapped ${JSON.stringify(paths.hostPath)} and ${JSON.stringify(paths.containerPath)}, and buildResumeArgv types both paths as strings before it builds the argv`);
  assert(paths.hostPath.endsWith(id) && paths.containerPath.endsWith(id), `sessionPaths landed ${JSON.stringify(paths.hostPath)} and ${JSON.stringify(paths.containerPath)}, and both paths must end in the validated session file name`);
  return paths;
}

function resumeEnvValueOk(value) {
  const accepted = (
    value !== undefined &&
    value !== null &&
    value !== "" &&
    !hasControlChars(value) &&
    !hasApostrophe(value) &&
    TERMINAL_ENV.test(value)
  );
  assert(typeof accepted === "boolean", `resumeEnvValueOk weighed ${JSON.stringify(value)} to ${typeof accepted}, and dockerResumeArgv adds the env flag only on a strict true`);
  assert(accepted === false || value !== "", `resumeEnvValueOk accepted ${JSON.stringify(value)}, and an empty env value is refused so the container default applies`);
  return accepted;
}

function dockerResumeArgv({ id, path, term, colorterm }) {
  assert(typeof id === "string", `dockerResumeArgv builds the exec script around container ${JSON.stringify(id)}, and buildResumeArgv refuses anything outside the docker id range first`);
  assert(typeof path === "string", `dockerResumeArgv targets the session file ${JSON.stringify(path)}, and sessionPaths only hands it an absolute, validated container path`);
  const envFlags = [];
  for (const [name, value] of [
    ["TERM", term],
    ["COLORTERM", colorterm],
  ]) {
    if (resumeEnvValueOk(value)) {
      envFlags.push("-e", `${name}=${value}`);
    }
  }
  const env = envFlags.length ? `${envFlags.join(" ")} ` : "";
  const script =
    `docker start ${id} >/dev/null 2>&1; ` +
    `docker exec -it ${env}${id} pi --session ${path} ` +
    `|| echo "${RESUME_HINT}"`;
  return ["sh", "-c", script];
}

function resumeContainerRefusal(id, path) {
  assert(typeof id === "string", `resumeContainerRefusal weighs ${JSON.stringify(id)}, and buildResumeArgv coerces the sandbox id to a string before it asks`);
  assert(typeof path === "string", `resumeContainerRefusal weighs the session path ${JSON.stringify(path)}, and buildResumeArgv coerces the mapped path to a string before it asks`);
  if (!CONTAINER_ID.test(id)) {
    return `sandbox container id ${JSON.stringify(id)} is not a docker id (12-64 hex)`;
  }
  if (!path.startsWith("/") || hasControlChars(path) || hasApostrophe(path)) {
    return `container session path ${JSON.stringify(path)} must be absolute, apostrophe-free, control-char-free`;
  }
  return null;
}

export function buildResumeArgv({ containerId, containerPath, term, colorterm }) {
  const id = String(containerId ?? "");
  const path = String(containerPath ?? "");
  const refusal = resumeContainerRefusal(id, path);
  assert(refusal === null || typeof refusal === "string", `buildResumeArgv weighed ${JSON.stringify(refusal)}, and resumeContainerRefusal answers either null or the reason string`);
  if (refusal) return { ok: false, reason: refusal };
  const argv = dockerResumeArgv({ id, path, term, colorterm });
  const rejection = resumeArgvRejection(argv);
  assert(rejection === null || typeof rejection === "string", `buildResumeArgv weighed ${JSON.stringify(rejection)}, and the resume validator answers either null or the reason string`);
  if (rejection) return { ok: false, reason: rejection };
  return { ok: true, argv, bytes: argv[2].length };
}
