/**
 * Seam: .github/scripts/test/gatefixturecarry.mjs — the one carry-list both gate-fixture builders
 * provision from: copyGateFixtures() lays the gate scripts and library trees a mirror step can reach
 * into the temporary repo it builds, so a step's gate cannot be carried by one builder and missing
 * from the other (#2036).
 */

import { join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const GATE_SCRIPTS = ["domains.mjs", "suite-guard.mjs", "suite-owner.mjs", "suite-stalldump.cjs", "suite-heartbeat.mjs", "suite-log-verdict.sh", "suite-telemetry.mjs", "deps-satisfied.mjs", "assertions-gate.mjs", "paddinggate.mjs", "docscopegate.mjs", "zanityledger.mjs", "gateverdict.mjs", "agentsbudgetgate.mjs", "agents-budget.json", "assertions-vetted.json", "assertions-allowlist.json", "suite-tmpdir.mjs"];
const GATE_LIBS = ["assertionslib", "domainslib", "paddinglib", "verifylocallib"];

export function copyGateFixtures(root, dir) {
  const into = join(dir, ".github", "scripts");
  for (const name of GATE_SCRIPTS) cpTree(join(root, ".github", "scripts", name), join(into, name));
  for (const name of GATE_LIBS) cpTree(join(root, ".github", "scripts", name), join(into, name), { recursive: true });
}
