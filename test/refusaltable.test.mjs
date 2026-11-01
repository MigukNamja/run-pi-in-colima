// #170 — refusal sentence table lockstep: one owner, zero hand-copies.
//
// Contract 5 of the #156 UX decision record: the 10 byte-exact refusal
// sentences shared across both launcher templates get ONE owner —
// bin/lib/sentences.sh (installer-private, ticket §2: the preflight refusals
// fire precisely when a bin/lib module is missing or unsourced, so the
// sentences must be baked into the launcher's own bytes at render time; the
// installer runs from its own clone, so the module is present wherever
// launchers.sh executes). Templates reference entries as __SENT_<NAME>__
// placeholders; the render feeds the table (bin/lib/launchers.sh expands the
// module-provided SENTENCE_ARGS array into both render_template calls; every
// test renderer sources the table the same way).
//
// Byte preservation is the acceptance gate and is deliberately NOT asserted
// here — it is delegated (ticket §5.3) to the golden byte-compares and the
// render==committed locksteps (templategolden, herdrrelease, envcheck,
// providerkeys, keygate, launchersphase), which feed the table and therefore
// fail on any value drift, sending wording changes through the re-bless
// ritual. This suite owns the template-side discipline instead:
//   1. no hand-copies survive (a value occurrence in a template is a
//      hand-copy — placeholders never contain values);
//   2. no dead entries, exact census counts (frozen below; a new shared
//      site means a conscious census bump — same culture as golden
//      re-blessing);
//   3. the module-provided args array stays in lockstep with the
//      assignments (the render wiring's source of truth).
// Red-first protocol (ticket §5): landed against the untouched tree first —
// red = no table, 25 literal homes; then table + placeholders + wiring →
// green.
//
// The census is frozen at #170 triage (per-template splits per ticket §1,
// re-derived from the ticket's byte-exact grep). Entries are indexed by NAME
// here, never by sentence text — the test never hardcodes the sentences;
// values are read by sourcing the module in a bash subshell (bash 3.2-safe —
// no ${!prefix@}).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);
const TABLE = R("bin/lib/sentences.sh");
const TEMPLATES = { tui: R("bin/lib/tpl/tui.sh.tpl"), afk: R("bin/lib/tpl/afk.sh.tpl") };

const CENSUS = {
  SENT_REINIT_SHIPS_LIBS: { tui: 6, afk: 9 }, // tui: 6 — +1 #242 tsname.sh source guard; afk: 9 — #181 afkreport + #242 tsname.sh source guard + #233 afklogrotate.sh source guard (conscious census bumps)
  SENT_RUN_TO_PROVISION: { tui: 2, afk: 2 },
  SENT_RUN_TO_PROVISION_MODELS: { tui: 1, afk: 1 },
  SENT_REINIT_TAG_BUILDER: { tui: 1, afk: 1 },
  SENT_DOCKER_CLI: { tui: 1, afk: 1 },
  SENT_DOCKER_DAEMON: { tui: 1, afk: 1 },
  SENT_STALE_TEMPLATE: { tui: 1, afk: 1 },
  SENT_PIMIRROR_REFRESH: { tui: 1, afk: 1 },
  SENT_NAME_VALUE: { tui: 1, afk: 1 }, // #242: --name needs a value / looks like a flag (both launchers)
  SENT_NAME_EMPTY: { tui: 1, afk: 1 }, // #242: label sanitizes to empty (both launchers)
};

// Enumerate entry NAMES by grepping the module; read VALUES by sourcing it in
// a bash subshell. A missing or unloadable module yields an empty table — the
// census test below reds on that with the migration message.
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
