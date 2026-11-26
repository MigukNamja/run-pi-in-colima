import { statSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { COCKPIT_ENTRY, COCKPIT_FLAGS, CezarImageError, HANDOFF_ENV, HANDOFF_PATH, KEY_ENV_PATTERN } from "./cezarimage-shared.mjs";

export function checkHandoff({ env, stat, read, path = HANDOFF_PATH }) {
  const offending = Object.keys(env).filter((k) => KEY_ENV_PATTERN.test(k));
  if (offending.length) {
    throw new CezarImageError(`refusing key material in env: ${offending.join(", ")}`);
  }
  let st;
  try {
    st = stat(path);
  } catch {
    throw new CezarImageError(`no data-key handoff at ${path}: the launcher must provide it`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new CezarImageError(`data-key handoff ${path} must be mode 0600`);
  }
  const text = read(path).trim();
  if (text === "") {
    throw new CezarImageError(`data-key handoff ${path} is empty`);
  }
  if (Buffer.from(text, "base64").length !== 32) {
    throw new CezarImageError(`data-key handoff ${path} is not a 32-byte key`);
  }
  return path;
}

export function startCockpit({ argv, env, stat = statSync, read = (p) => readFileSync(p, "utf8"), launch = spawn }) {
  const path = checkHandoff({ env, stat, read });
  const { CEZ_REMOTE: _remote, ...rest } = env;
  return launch("node", [COCKPIT_ENTRY, "serve", ...argv, ...COCKPIT_FLAGS], { stdio: "inherit", env: { ...rest, [HANDOFF_ENV]: path } });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const child = startCockpit({ argv: process.argv.slice(2), env: process.env });
    child.on("exit", (code) => process.exit(code ?? 1));
  } catch (err) {
    if (!(err instanceof CezarImageError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
