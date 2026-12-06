import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

const PROBE = "/probe";

export function verifyShared({ docker, tag, probes, fs = nodeFs, token = () => randomBytes(8).toString("hex") }) {
  const entries = probes.map(({ dir, loss }) => ({ dir: resolve(dir), loss, name: `.share-probe-${token()}` }));
  for (const e of entries) fs.writeFileSync(join(e.dir, e.name), "");
  const bind = (e, i) => ["-v", `${e.dir}:${PROBE}${i}:ro`];
  const args = ["run", "--rm", "--entrypoint", "sh", ...entries.flatMap(bind), tag, "-c", entries.map((e, i) => `test -f ${PROBE}${i}/${e.name}`).join(" && ")];
  try {
    docker(args);
  } catch {
    throw new CezarLaunchError(`${entries.map((e) => `${e.dir} is not proven visible inside the Colima VM, so ${e.loss} would be lost with the VM`).join("; ")}: ${entries.map((e) => e.dir).join(" and ")} ${entries.length > 1 ? "are" : "is"} outside the home directory Colima shares read-write by default, so add ${entries.length > 1 ? "them" : "it"} under mounts: (writable: true) in ~/.colima/default/colima.yaml, then run colima restart`);
  } finally {
    for (const e of entries) { try { fs.rmSync(join(e.dir, e.name), { force: true }); } catch {} }
  }
}
