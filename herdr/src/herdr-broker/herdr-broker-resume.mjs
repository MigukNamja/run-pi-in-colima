import { CONTAINER_SESSION_DIR, RESUME_HINT } from "./herdr-broker-wire.mjs";

const TERMINAL_ENV = /^[A-Za-z0-9._+-]+$/;
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;
const SESSION_FILE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jsonl$/;
const PLAIN_COMMAND_NAME = /^[A-Za-z0-9_.-]+$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8192;

function hasControlChars(value) {
  return CONTROL_CHARS.test(value);
}

function hasApostrophe(value) {
  return String(value).includes("'");
}

function isPlainCommandName(value) {
  const name = String(value);
  return PLAIN_COMMAND_NAME.test(name) && !name.startsWith("-");
}

function argvBytes(argv) {
  return argv.reduce((n, a) => n + String(a).length, 0);
}

function resumeArgvRules({ maxArgs, maxBytes }) {
  return [
    [(argv) => argv.length === 0, "resume_argv must not be empty"],
    [(argv) => argv.length > maxArgs, `resume_argv allows at most ${maxArgs} arguments`],
    [(argv) => argvBytes(argv) > maxBytes, `resume_argv allows at most ${maxBytes} bytes`],
    [(argv) => argv.some(hasControlChars), "resume_argv must not contain control characters"],
    [(argv) => argv.some(hasApostrophe), "resume_argv must not contain apostrophes"],
    [(argv) => !isPlainCommandName(argv[0]), "resume_argv must start with a plain command name, not a path"],
  ];
}

export function resumeArgvRejection(argv, { maxArgs = MAX_RESUME_ARGS, maxBytes = MAX_RESUME_BYTES } = {}) {
  if (!Array.isArray(argv)) return "resume_argv must not be empty";
  const violated = resumeArgvRules({ maxArgs, maxBytes }).find(([applies]) => applies(argv));
  return violated ? violated[1] : null;
}

export function sessionPrefixHolds(hostSessionsDir, containerSessionDir = CONTAINER_SESSION_DIR) {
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
  return {
    ok: true,
    hostPath: `${String(hostSessionsDir).replace(/\/+$/, "")}/${id}`,
    containerPath: `${String(containerSessionDir).replace(/\/+$/, "")}/${id}`,
  };
}

function resumeEnvValueOk(value) {
  return (
    value !== undefined &&
    value !== null &&
    value !== "" &&
    !hasControlChars(value) &&
    !hasApostrophe(value) &&
    TERMINAL_ENV.test(value)
  );
}

function dockerResumeArgv({ id, path, term, colorterm }) {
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
  if (refusal) return { ok: false, reason: refusal };
  const argv = dockerResumeArgv({ id, path, term, colorterm });
  const rejection = resumeArgvRejection(argv);
  if (rejection) return { ok: false, reason: rejection };
  return { ok: true, argv, bytes: argv[2].length };
}
