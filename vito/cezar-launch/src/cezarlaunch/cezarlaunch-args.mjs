import { COCKPIT_PORT, EXPORT_ENV, EXPORT_PATH } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { CONTAINER_UID, DATA_TARGET } from "./cezarlaunch-shared.mjs";

export function createArgs({ name, tag, network, proxyEnv, caMount, dataMounts, argv = [] }) {
  const env = Object.entries({ ...proxyEnv, CEZ_HOME: DATA_TARGET, [EXPORT_ENV]: EXPORT_PATH }).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return [
    "create", "--name", name, "--network", network,
    "-p", `127.0.0.1:${COCKPIT_PORT}:${COCKPIT_PORT}`,
    "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", "/tmp:mode=1777,size=16m",
    ...env,
    "-v", caMount,
    ...dataMounts.flatMap((m) => ["-v", m]),
    tag, ...argv,
  ];
}
