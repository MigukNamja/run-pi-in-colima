import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, RUNNER, tempRepo, names } from "../../../harness/lib/domainmapkit.mjs";

test("#621 a run states its egress rung once — a marked run says it builds no rung, an unmarked run names the rung it selected", () => {
  const repo = tempRepo();
  try {
    repo.commit("vito/front-end/src/api/client.ts");
    const log = join(mkdtempSync(join(tmpdir(), "domainmap-log-")), "run.log");
    const marked = spawnSync(
      process.execPath,
      [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", log],
      { cwd: repo.dir, encoding: "utf8", env: { ...process.env, RPI_EGRESS_DENIED_NS: "docker" } },
    );
    assert.equal(marked.status, 0, `${marked.stdout}\n${marked.stderr}`);
    const markedLines = marked.stderr.split("\n").filter((l) => l.startsWith("egress deny: "));
    assert.equal(markedLines.length, 1, `one egress line per process, never one per domain:\n${marked.stderr}`);
    assert.match(markedLines[0], /^egress deny: marker — /);
    assert.match(markedLines[0], /mechanism: docker/, "the inherited mechanism is named");
    assert.match(markedLines[0], /this run builds no rung/, "a green here exercised the outer wrap, not the docker rung");

    const { RPI_EGRESS_DENIED_NS: _marker, ...unmarkedEnv } = process.env;
    const unmarked = spawnSync(
      process.execPath,
      [RUNNER, "run", "--root", repo.dir, "--base", "HEAD~1", "--all", "--log", log],
      { cwd: repo.dir, encoding: "utf8", env: unmarkedEnv },
    );
    assert.equal(unmarked.status, 0, `${unmarked.stdout}\n${unmarked.stderr}`);
    const unmarkedLines = unmarked.stderr.split("\n").filter((l) => l.startsWith("egress deny: "));
    assert.equal(unmarkedLines.length, 1, `one egress line per process:\n${unmarked.stderr}`);
    assert.match(
      unmarkedLines[0],
      /^egress deny: (unshare rung|docker rung|UNAVAILABLE)/,
      `the rung the host actually selected is named: ${unmarkedLines[0]}`,
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#610 the domains runner answers through a symlinked entry path (macOS /var -> /private/var)", () => {
  const link = mkdtempSync(join(tmpdir(), "domainmap-link-"));
  const repo = tempRepo();
  try {
    symlinkSync(join(ROOT, ".github", "scripts"), join(link, "scripts"));
    repo.commit("vito/front-end/src/api/client.ts");
    const r = spawnSync(
      process.execPath,
      [join(link, "scripts", "domains.mjs"), "plan", "--root", repo.dir, "--base", "HEAD~1", "--json"],
      { cwd: repo.dir, encoding: "utf8" },
    );
    assert.equal(r.status, 0, `the runner must answer, not fall silent, when its entry path resolves through a symlink:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(names(JSON.parse(r.stdout)), ["vito/front-end"], "the plan must be printed, not a silent exit 0");
  } finally {
    rmSync(link, { recursive: true, force: true });
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("#610 no entry guard in .github/scripts carries the string-form identity check — the silent-pass hazard", () => {
  const stringForm = /import\.meta\.url\s*={2,3}\s*pathToFileURL\(|pathToFileURL\([^)]*\)(?:\.href)?\s*={2,3}\s*import\.meta\.url/;
  const offenders = readdirSync(join(ROOT, ".github", "scripts"))
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => stringForm.test(readFileSync(join(ROOT, ".github", "scripts", f), "utf8")));
  assert.deepEqual(
    offenders,
    [],
    "an entry guard must compare realpathSync(argv[1]) with realpathSync(fileURLToPath(import.meta.url)), false on throw — the string form falls silent when the entry path resolves through a symlink",
  );
});
