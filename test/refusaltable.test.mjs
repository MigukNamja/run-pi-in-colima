
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);
const TABLE = R("bin/lib/sentences.sh");
const TEMPLATES = { tui: R("bin/lib/tpl/tui.sh.tpl"), afk: R("bin/lib/tpl/afk.sh.tpl") };

const CENSUS = {
  SENT_REINIT_SHIPS_LIBS: { tui: 6, afk: 9 },
  SENT_RUN_TO_PROVISION: { tui: 2, afk: 2 },
  SENT_RUN_TO_PROVISION_MODELS: { tui: 1, afk: 1 },
  SENT_REINIT_TAG_BUILDER: { tui: 1, afk: 1 },
  SENT_DOCKER_CLI: { tui: 1, afk: 1 },
  SENT_DOCKER_DAEMON: { tui: 1, afk: 1 },
  SENT_STALE_TEMPLATE: { tui: 1, afk: 1 },
  SENT_PIMIRROR_REFRESH: { tui: 1, afk: 1 },
  SENT_NAME_VALUE: { tui: 1, afk: 1 },
  SENT_NAME_EMPTY: { tui: 1, afk: 1 },
};

function tableEntries() {
  let names = [];
  try {
    names = [...readFileSync(TABLE, "utf8").matchAll(/^SENT_[A-Z0-9_]+=/gm)].map((m) => m[0].slice(0, -1));
  } catch {
    return { names: [], values: {} };
  }
  const r = spawnSync(
    "bash",
    ["-c", 'set -eu\nsource "$1"\nshift\nfor n in "$@"; do printf \'%s=%s\n\' "$n" "${!n}"; done', "table", TABLE, ...names],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `sourcing bin/lib/sentences.sh failed: ${r.stderr}`);
  const values = {};
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const eq = line.indexOf("=");
    values[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return { names, values };
}

const tplSrc = (tpl) => readFileSync(TEMPLATES[tpl], "utf8");
const countOccurrences = (src, needle) => src.split(needle).length - 1;

test("#170 the table exists and carries exactly the frozen census entries", () => {
  const { names } = tableEntries();
  assert.deepEqual(
    [...names].sort(),
    Object.keys(CENSUS).sort(),
    "bin/lib/sentences.sh must carry exactly the 8 census entries — a missing entry is unfinished #170 migration; an extra entry is a new shared sentence that needs a conscious census bump",
  );
});

test("#170 no hand-copies survive: zero occurrences of any table value in either launcher template", () => {
  const { names, values } = tableEntries();
  const copies = [];
  for (const name of names) {
    for (const tpl of ["tui", "afk"]) {
      if (tplSrc(tpl).includes(values[name])) copies.push(`${tpl}.sh.tpl still hand-copies ${name}`);
    }
  }
  assert.deepEqual(
    copies,
    [],
    "placeholders never contain values, so any value occurrence in a template is a hand-copy — migrate it to the __SENT_<NAME>__ placeholder (nesting note: SENT_RUN_TO_PROVISION is a substring of SENT_RUN_TO_PROVISION_MODELS, so this scan may flag the models line too while it is still hand-copied; the signal is imprecise, not wrong)",
  );
});

test("#170 no dead entries: every placeholder occurs exactly its census count, per template", () => {
  const problems = [];
  for (const [name, splits] of Object.entries(CENSUS)) {
    for (const tpl of ["tui", "afk"]) {
      const got = countOccurrences(tplSrc(tpl), `__${name}__`);
      if (got !== splits[tpl]) problems.push(`${name} in ${tpl}.sh.tpl: ${got} placeholder(s), census wants ${splits[tpl]}`);
    }
  }
  assert.deepEqual(
    problems,
    [],
    "the census is frozen — a count drift means a site was added, removed or half-migrated; finish the migration or bump the census consciously (same culture as golden re-blessing)",
  );
});

test("#170 no orphan placeholders: every __SENT_*__ token in either template is a census entry", () => {
  const seen = new Set();
  for (const tpl of ["tui", "afk"]) {
    for (const m of tplSrc(tpl).matchAll(/__(SENT_[A-Z0-9_]+)__/g)) seen.add(m[1]);
  }
  const orphans = [...seen].filter((n) => !(n in CENSUS));
  assert.deepEqual(orphans, [], "a placeholder outside the census would render only if wired — the census is the closed inventory; add the entry consciously");
});

test("#170 the module-provided args array stays in lockstep with the assignments", () => {
  const { names } = tableEntries();
  const r = spawnSync(
    "bash",
    ["-c", 'set -eu\nsource "$1"\nfor kv in "${SENTENCE_ARGS[@]}"; do printf \'%s\\n\' "${kv%%=*}"; done', "args", TABLE],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `bin/lib/sentences.sh must define SENTENCE_ARGS — the render wiring's source of truth, expanded verbatim by launchers.sh and every test renderer: ${r.stderr}`);
  const argsNames = r.stdout.split("\n").filter(Boolean);
  assert.deepEqual(
    [...argsNames].sort(),
    [...names].sort(),
    "SENTENCE_ARGS must carry exactly the module's assignments, one arg per entry",
  );
});
