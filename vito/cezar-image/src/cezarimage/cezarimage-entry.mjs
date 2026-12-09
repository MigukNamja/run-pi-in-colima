import { spawn } from "node:child_process";
import { startEmbedForward, startForwarder as realForwarder, startSystemOneForward } from "./cezarimage-forward.mjs";
import { COCKPIT_ENTRY, COCKPIT_FLAGS, CezarImageError, EXPORT_ENV, HOSTED_MARKER_ENV, KEY_ENV_PATTERN, REFUSED_ENV } from "./cezarimage-shared.mjs";

export function checkEnv({ env }) {
  const offending = Object.keys(env).filter((k) => k !== EXPORT_ENV && (KEY_ENV_PATTERN.test(k) || REFUSED_ENV.includes(k)));
  if (offending.length) {
    throw new CezarImageError(`refusing key material in env: ${offending.join(", ")}`);
  }
  if (!env[EXPORT_ENV]) {
    throw new CezarImageError(`${EXPORT_ENV} is not set: the cockpit starts only in read-only secrets mode, from the launcher's export`);
  }
  return env[EXPORT_ENV];
}

export function startImageCockpit({ argv, env, launch = spawn, forward = realForwarder, embedForward = startEmbedForward, systemOneForward = startSystemOneForward }) {
  checkEnv({ env });
  const { CEZ_REMOTE: _remote, ...rest } = env;
  const child = launch("node", [COCKPIT_ENTRY, "serve", ...argv, ...COCKPIT_FLAGS], { stdio: "inherit", env: env[HOSTED_MARKER_ENV] === "1" ? env : rest });
  const forwarding = forward();
  const embedForwarding = embedForward({ env });
  const systemOneForwarding = systemOneForward({ env });
  return { child, forwarding, embedForwarding, systemOneForwarding };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { child, forwarding, embedForwarding, systemOneForwarding } = startImageCockpit({ argv: process.argv.slice(2), env: process.env });
    forwarding.catch((err) => {
      process.stderr.write(`forwarder failed: ${err.message}\n`);
      child.kill();
      process.exit(1);
    });
    embedForwarding?.catch((err) => process.stderr.write(`embeddings forwarder unavailable: ${err.message}\n`));
    systemOneForwarding?.catch((err) => process.stderr.write(`system one forwarder unavailable: ${err.message}\n`));
    child.on("exit", (code) => process.exit(code ?? 1));
  } catch (err) {
    if (!(err instanceof CezarImageError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
