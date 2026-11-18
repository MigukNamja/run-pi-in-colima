/**
 * The M8 placeholder verdicts and the A1 quoted-value refusals over the
 * problem classifier, plus env_declared_names' key-name filter (#528).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { LIB, runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("THE BUG (M8): a double-quoted placeholder is 'placeholder', not ok", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE"\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: a single-quoted placeholder is 'placeholder'", () => {
  withEnvFile("GREENPT_API_KEY='PASTE_X'\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: an unquoted placeholder is still 'placeholder'", () => {
  withEnvFile("GREENPT_API_KEY=PASTE_DEDICATED_GREENPT_KEY_HERE\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: a quoted placeholder with padding is 'placeholder'", () => {
  withEnvFile('GREENPT_API_KEY=  "PASTE_X"  \n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("problem: a real value is 'ok', and stdout is exactly the token (values never echoed)", () => {
  withEnvFile("GH_TOKEN=ghp_realvalue123\nGREENPT_API_KEY=sk-real\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
    assert.ok(!r.stdout.includes("ghp_realvalue123"), "the value must never be echoed");
  });
});

test("problem: the last KEY= line wins for duplicate keys", () => {
  withEnvFile("GH_TOKEN=PASTE_OLD\nGH_TOKEN=ghp_new\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
  });
});


test("A1: a leading unbalanced quote is refused (new 'quoted' token), not 'ok'", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: a single-quote leading stray is refused too", () => {
  withEnvFile("GREENPT_API_KEY='PASTE_X\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: a trailing stray quote on an otherwise-real value is refused (fail closed)", () => {
  withEnvFile('GREENPT_API_KEY=sk-abc123"\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: balanced-quote and padded placeholder variants are still 'placeholder' — no regression", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_X"\nGH_TOKEN=\'PASTE_Y\'\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholderplaceholder");
  });
});

test("A1: a real unquoted value stays 'ok' — the new refusal must not over-block", () => {
  withEnvFile("GREENPT_API_KEY=sk-real-value_123\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
  });
});

test("#528 env_declared_names: a key whose first character is not a letter is skipped, valid siblings still declared", () => {
  withEnvFile("GH_TOKEN=github_pat_e2e\n1BAD_START=y\n_OK=z\n", (f) => {
    const r = runLib(`env_declared_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    const names = r.stdout.split("\n").filter(Boolean);
    assert.deepEqual(names, ["GH_TOKEN", "_OK"], "the digit-leading key is not a declared name; letter/underscore-leading keys are");
  });
});
