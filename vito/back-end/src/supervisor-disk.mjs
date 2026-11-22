import { statfsSync } from "node:fs";
import { StewardHttpError } from "./supervisor-errors.mjs";

const GIB = 1024 ** 3;

export function readVolume(dir) {
  const s = statfsSync(dir);
  return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
}

export function diskFloorBytes(totalBytes) {
  return Math.min(GIB, totalBytes * 0.02);
}

export function assertDiskFloor(runsDir, readVolumeImpl = readVolume) {
  let volume;
  try {
    volume = readVolumeImpl(runsDir);
  } catch {
    return;
  }
  const floor = diskFloorBytes(volume.totalBytes);
  if (volume.freeBytes < floor) {
    const mb = (n) => Math.round(n / 1024 ** 2);
    throw new StewardHttpError(
      507,
      `the run was not started: only ${mb(volume.freeBytes)} MiB is free on the volume holding ${runsDir} (floor ${mb(floor)} MiB) — retention: prune finished runs under vito/orchestrator/.runs/ to free space`,
    );
  }
}
