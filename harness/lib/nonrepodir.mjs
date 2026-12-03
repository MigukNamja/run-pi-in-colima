import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chooseScratch, inRepo } from "../../.github/scripts/suite-tmpdir.mjs";

export const scratchBase = () => (inRepo(tmpdir()) ? (chooseScratch({ minKb: 0 }).dir ?? tmpdir()) : tmpdir());

export const holdCeiling = (dir) => {
  const parent = realpathSync(dirname(dir));
  const held = (process.env.GIT_CEILING_DIRECTORIES ?? "").split(":").filter(Boolean);
  if (!held.includes(parent)) process.env.GIT_CEILING_DIRECTORIES = [...held, parent].join(":");
  return dir;
};

export const nonRepoDir = (prefix) => holdCeiling(mkdtempSync(join(scratchBase(), prefix)));
