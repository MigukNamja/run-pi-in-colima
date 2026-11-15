function formatVolumeMount(mount, selinuxLabel) {
  const base = `${mount.hostPath}:${mount.sandboxPath}`;
  const options = [mount.readonly ? "ro" : undefined, selinuxLabel || undefined]
    .filter((option) => option !== undefined)
    .join(",");
  return options ? `${base}:${options}` : base;
}

export function buildDockerRunArgs({
  containerName,
  labels,
  env,
  volumeMounts,
  workdir,
  user,
  network,
  groups,
  devices,
  cpus,
  selinuxLabel,
  imageName,
}) {
  const labelFlags = Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]);
  const envFlags = Object.entries(env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const volumeFlags = volumeMounts.flatMap((m) => ["-v", formatVolumeMount(m, selinuxLabel)]);
  const workdirFlags = workdir ? ["-w", workdir] : [];
  const userFlags = user ? ["--user", user] : [];
  const networks = network ? (Array.isArray(network) ? network : [network]) : [];
  const networkFlags = networks.flatMap((n) => ["--network", n]);
  const groupAddFlags = (groups ?? []).flatMap((g) => ["--group-add", String(g)]);
  const deviceFlags = (devices ?? []).flatMap((d) => ["--device", d]);
  const cpusFlags = cpus !== undefined ? ["--cpus", String(cpus)] : [];
  return [
    "run",
    "-d",
    "--name",
    containerName,
    ...labelFlags,
    ...envFlags,
    ...volumeFlags,
    ...workdirFlags,
    ...userFlags,
    ...networkFlags,
    ...groupAddFlags,
    ...deviceFlags,
    ...cpusFlags,
    imageName,
  ];
}
