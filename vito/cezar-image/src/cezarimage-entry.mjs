import { statSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { COCKPIT_ENTRY, CezarImageError, HANDOFF_PATH, KEY_ENV_PATTERN } from "./cezarimage-shared.mjs";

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
  if (read(path).trim() === "") {
    throw new CezarImageError(`data-key handoff ${path} is empty`);
  }
  return path;
}

export function startCockpit({ argv, env, stat = statSync, read = (p) => readFileSync(p, "utf8"), launch = spawn }) {
  checkHandoff({ env, stat, read });
  return launch("node", [COCKPIT_ENTRY, "serve", ...argv], { stdio: "inherit", env });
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
