import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function seedTsx(dir) {
  const bin = join(dir, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "tsx"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
}
