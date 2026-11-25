import { HANDOFF_PATH } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { CONTAINER_UID } from "./cezarlaunch-shared.mjs";

export function createArgs({ name, tag, network, proxyEnv, caMount, dataMounts, keyFile, argv = [] }) {
  const env = Object.entries(proxyEnv).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return [
    "create", "--name", name, "--network", network,
    "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m",
    ...env,
    "-v", caMount,
    ...dataMounts.flatMap((m) => ["-v", m]),
    "--mount", `type=bind,source=${keyFile},target=${HANDOFF_PATH},readonly`,
    tag, ...argv,
  ];
}
