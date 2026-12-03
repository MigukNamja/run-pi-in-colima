import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as nodeFs from "node:fs";
import { CezarLaunchError } from "./cezarlaunch-shared.mjs";

export function verifyShared({ docker, tag, dir, fs = nodeFs, token = () => randomBytes(8).toString("hex") }) {
  const name = `.share-probe-${token()}`;
  fs.writeFileSync(join(dir, name), "");
  try {
    docker(["run", "--rm", "--entrypoint", "test", "-v", `${dir}:/probe:ro`, tag, "-f", `/probe/${name}`]);
  } catch {
    throw new CezarLaunchError(`${dir} is not visible inside the Colima VM, so clones under /repos would be lost with the VM: add ${dir} with writable: true to mounts: in ~/.colima/default/colima.yaml, then run colima restart`);
  } finally {
    try { fs.rmSync(join(dir, name), { force: true }); } catch {}
  }
}
