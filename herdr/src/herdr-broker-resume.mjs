import { CONTAINER_SESSION_DIR, RESUME_HINT } from "./herdr-broker-wire.mjs";

const TERMINAL_ENV = /^[A-Za-z0-9._+-]+$/;
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;
const SESSION_FILE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jsonl$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8192;

export function resumeArgvRejection(argv, { maxArgs = MAX_RESUME_ARGS, maxBytes = MAX_RESUME_BYTES } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) return "resume_argv must not be empty";
  if (argv.length > maxArgs) return `resume_argv allows at most ${maxArgs} arguments`;
  if (argv.reduce((n, a) => n + String(a).length, 0) > maxBytes) {
    return `resume_argv allows at most ${maxBytes} bytes`;
  }
  if (argv.some((a) => CONTROL_CHARS.test(a))) return "resume_argv must not contain control characters";
  if (argv.some((a) => String(a).includes("'"))) return "resume_argv must not contain apostrophes";
  const first = String(argv[0]);
  if (!/^[A-Za-z0-9_.-]+$/.test(first) || first.startsWith("-")) {
    return "resume_argv must start with a plain command name, not a path";
  }
  return null;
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
    !CONTROL_CHARS.test(value) &&
    !String(value).includes("'") &&
    TERMINAL_ENV.test(value)
  );
}

export function buildResumeArgv({ containerId, containerPath, term, colorterm }) {
  const id = String(containerId ?? "");
  if (!CONTAINER_ID.test(id)) {
    return { ok: false, reason: `sandbox container id ${JSON.stringify(id)} is not a docker id (12-64 hex)` };
  }
  const path = String(containerPath ?? "");
  if (!path.startsWith("/") || CONTROL_CHARS.test(path) || path.includes("'")) {
    return { ok: false, reason: `container session path ${JSON.stringify(path)} must be absolute, apostrophe-free, control-char-free` };
  }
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
  const argv = ["sh", "-c", script];
  const rejection = resumeArgvRejection(argv);
  if (rejection) return { ok: false, reason: rejection };
  return { ok: true, argv, bytes: script.length };
}
