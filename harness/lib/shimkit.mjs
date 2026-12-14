import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function shimEnv(dir, name, body) {
  assert(
    typeof name === "string" && name.length > 0 && !name.includes("/"),
    `shimEnv: the name is the command a script resolves on PATH, so it must be one bare command word — got ${JSON.stringify(name)}, whose length is ${typeof name === "string" ? name.length : "not a string"}; a path or an empty name writes a file no command can reach, so the call passes without ever hitting the shim`,
  );
  assert(
    typeof body === "string",
    "shimEnv: the body is written under a `#!/bin/sh` line and then executed, so a non-string lands as junk the shim runs and fails on",
  );
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, "bin", name), 0o755);
  return { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir };
}
