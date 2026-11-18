import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const SMOKE = join(ROOT, "test", "e2e", "smoke.sh");
export const WIZARD = join(ROOT, "test", "e2e", "host-wizard.sh");
export const REPROVISION = join(ROOT, "test", "e2e", "reprovision.sh");
export const WORKFLOW = join(ROOT, ".github", "workflows", "e2e-smoke.yml");
export const TEST_YML = join(ROOT, ".github", "workflows", "test.yml");

export const smoke = () => readFileSync(SMOKE, "utf8");
export const wizard = () => readFileSync(WIZARD, "utf8");
export const reprovision = () => readFileSync(REPROVISION, "utf8");
export const workflow = () => readFileSync(WORKFLOW, "utf8");
