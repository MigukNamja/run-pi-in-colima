import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StewardHttpError } from "./supervisor-errors.mjs";

export const HOST_TOKEN_HEADER = "x-vito-host-token";

export function hostTokenFile(repoRoot, env = process.env) {
  return env.VITO_STEWARD_HOST_TOKEN_FILE || join(repoRoot, "tmp", "vito-steward-host-token");
}

export function provisionHostToken(repoRoot, env = process.env) {
  const token = randomBytes(32).toString("hex");
  const file = hostTokenFile(repoRoot, env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

export function rejectWithoutHostToken(req, hostToken) {
  if (!hostToken) return;
  const given = Buffer.from(String(req.headers[HOST_TOKEN_HEADER] ?? ""));
  const want = Buffer.from(hostToken);
  if (given.length === want.length && timingSafeEqual(given, want)) return;
  throw new StewardHttpError(401, `every route needs a valid ${HOST_TOKEN_HEADER} header`);
}
