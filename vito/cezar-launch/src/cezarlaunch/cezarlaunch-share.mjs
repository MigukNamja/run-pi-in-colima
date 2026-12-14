import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

const PROBE = "/probe";

export function verifyShared({ docker, tag, probes, fs = nodeFs, token = () => randomBytes(8).toString("hex") }) {
  assert(Array.isArray(probes), `verifyShared probes ${JSON.stringify(probes)} for the workspace, and its callers list the host directories the container has to be able to bind`);
  const entries = probes.map(({ dir, loss }) => ({ dir: resolve(dir), loss, name: `.share-probe-${token()}` }));
  assert(entries.length === probes.length, `verifyShared prepared ${JSON.stringify(entries.map((e) => e.dir))} out of ${JSON.stringify(probes.map((p) => p.dir))}, and a probe that never became a bind would leave a workspace directory unproven`);
  for (const e of entries) fs.writeFileSync(join(e.dir, e.name), "");
  try {
    const bind = (e, i) => {
      assert(typeof e.dir === "string", `bind mounts ${JSON.stringify(e.dir)} read-only, and the probe file was written into that very directory on the host`);
      const spec = ["-v", `${e.dir}:${PROBE}${i}:ro`];
      assert(spec[1].includes(`${PROBE}${i}`), `bind answered ${JSON.stringify(spec)}, and a mount that does not name its own probe slot would prove the wrong directory`);
      return spec;
    };
    const args = ["run", "--rm", "--entrypoint", "sh", ...entries.flatMap(bind), tag, "-c", entries.map((e, i) => `test -f ${PROBE}${i}/${e.name}`).join(" && ")];
    docker(args);
  } catch {
    throw new CezarLaunchError(`${entries.map((e) => `${e.dir} is not proven visible inside the Colima VM, so ${e.loss} would be lost with the VM`).join("; ")}: ${entries.map((e) => e.dir).join(" and ")} ${entries.length > 1 ? "are" : "is"} outside the home directory Colima shares read-write by default, so add ${entries.length > 1 ? "them" : "it"} under mounts: (writable: true) in ~/.colima/default/colima.yaml, then run colima restart`);
  } finally {
    const left = [];
    for (const e of entries) {
      const probe = join(e.dir, e.name);
      try { fs.rmSync(probe, { force: true }); } catch (e2) { left.push(`${probe}: ${String(e2?.message ?? e2)}`); }
    }
    for (const line of left) process.stderr.write(`vito: the share probe is still on disk: ${line}\n`);
  }
}
