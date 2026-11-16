/**
 * Seam: bin/lib/envcheck.sh with its bin/lib/envchecklib topic modules — the
 * env gate family's owner suite. This entry keeps the value normalizer and
 * the problem classifier's missing verdict;
 * the topic siblings continue the family (envcheck-helpers.mjs is the one
 * import surface): tokens (M8/A1 quoted), agreement, require/ref, storegate,
 * wire, launchcredential, forwardnames, proxyenv, proxyforward, proxyshapes,
 * sweepsemantics, keygatephase, modelsphase, vocabextraction, vocabgates.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { LIB, runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("normalize: a plain value passes through unchanged", () => {
  const r = runLib('normalize_env_value "sk-abc123"');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "sk-abc123");
});

test("normalize: a double-quoted value is unquoted", () => {
  const r = runLib('normalize_env_value \'"PASTE_DEDICATED_GREENPT_KEY_HERE"\'');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "PASTE_DEDICATED_GREENPT_KEY_HERE");
});

test("normalize: a single-quoted value is unquoted", () => {
  const r = runLib("normalize_env_value \"'PASTE_X'\"");
  assert.equal(r.stdout, "PASTE_X");
});

test("normalize: quoted value with outer whitespace is unquoted and trimmed", () => {
  const r = runLib('normalize_env_value " \t\\"PASTE_X\\"  "');
  assert.equal(r.stdout, "PASTE_X");
});

test("normalize: quoted-empty becomes empty", () => {
  const r = runLib('normalize_env_value \'""\'');
  assert.equal(r.stdout, "");
});

test("normalize: whitespace-only becomes empty", () => {
  const r = runLib('normalize_env_value "   "');
  assert.equal(r.stdout, "");
});

test("normalize: an unbalanced quote is left alone (no destructive strip)", () => {
  const r = runLib('normalize_env_value \'"sk-halfquoted\'');
  assert.equal(r.stdout, '"sk-halfquoted');
});

test("normalize: interior spaces are preserved", () => {
  const r = runLib('normalize_env_value \'"a b c"\'');
  assert.equal(r.stdout, "a b c");
});

test("problem: absent key is 'missing'", () => {
  withEnvFile("GREENPT_API_KEY=real\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "missing");
  });
});

test("problem: empty value is 'missing'", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});

test("problem: whitespace-only value is 'missing' (rejected at the gate)", () => {
  withEnvFile("GH_TOKEN=   \n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});

test("problem: quoted-empty value is 'missing' (rejected at the gate)", () => {
  withEnvFile('GH_TOKEN=""\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});
