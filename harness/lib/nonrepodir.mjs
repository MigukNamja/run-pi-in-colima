import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chooseScratch, inRepo } from "../../.github/scripts/suite-tmpdir.mjs";

export const scratchBase = () => {
  const here = tmpdir();
  const base = inRepo(here) ? (chooseScratch({ minKb: 0 }).dir ?? here) : here;
  assert(typeof base === "string" && base.length > 0, `scratchBase settled on ${JSON.stringify(base)} as the directory this suite's fixtures go in, and an empty base makes mkdtemp create its directories under the working directory — the run would scatter fixtures over the tree it is testing`);
  assert(existsSync(base), `scratchBase chose ${JSON.stringify(base)} and it is not there, and mkdtempSync refuses a base that does not exist — every fixture in the run would fail to be created before any assertion about it ran`);
  return base;
};

export const holdCeiling = (dir) => {
  assert(typeof dir === "string" && dir.length > 0, `holdCeiling was told to ceiling git above ${JSON.stringify(dir)}, and dirname of an empty string is "." — git would walk out of the fixture into the real tree and read its .git as the fixture's`);
  const parent = realpathSync(dirname(dir));
  const held = (process.env.GIT_CEILING_DIRECTORIES ?? "").split(":").filter(Boolean);
  if (!held.includes(parent)) process.env.GIT_CEILING_DIRECTORIES = [...held, parent].join(":");
  assert(process.env.GIT_CEILING_DIRECTORIES.split(":").includes(parent), `holdCeiling ceilinged git at ${JSON.stringify(parent)} for the fixture in ${JSON.stringify(dir)} and the ceiling list still does not name it, so git would walk past the fixture into the tree around it — a fixture meant to stand outside a repository would answer repoRoot() as if inside one`);
  return dir;
};

export const nonRepoDir = (prefix) => {
  assert(typeof prefix === "string" && prefix.length > 0, `nonRepoDir was asked for a temporary directory named ${JSON.stringify(prefix)}, and join() with an empty prefix leaves mkdtemp no prefix — suites sharing a scratch base would then land in each other's directories and read one another's fixtures`);
  const dir = holdCeiling(mkdtempSync(join(scratchBase(), prefix)));
  assert(!inRepo(dir), `nonRepoDir made ${JSON.stringify(dir)} to stand in for a tree that is not a git repository, and holdCeiling only stops git from walking upwards — a base that is itself inside a repository would still answer repoRoot() for anything that reaches past the ceiling`);
  return dir;
};