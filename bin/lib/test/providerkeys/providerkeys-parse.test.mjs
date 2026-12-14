import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENVCHECK, OWNER, ROOT, greenpt, parse } from "./providerkeys-helpers.mjs";

test("a canonical reference parses to exactly [GREENPT_API_KEY], no violations", () => {
  const r = parse(greenpt("${GREENPT_API_KEY}"), ["greenpt"]);
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
  assert.equal(r.keyless, "");
  assert.equal(r.nocred, "");
});

test("the family ignores case, '_' and '-': REDPT_API_KEY == RedPT for provider RedPT", () => {
  const r = parse({ providers: { RedPT: { apiKey: "${redpt_api_KEY}" } } });
  assert.equal(r.required, "redpt_api_KEY", "the DECLARED spelling is what .env and guards use");
  assert.equal(r.viol, "");
});

test("a bare $VAR reference is ref-shaped (envcheck parity) and canonical", () => {
  const r = parse(greenpt("$GREENPT_API_KEY"));
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
});

test("a reference outside the derived family is noncanonical_name (loud, fix the file)", () => {
  const r = parse(greenpt("${MY_GREENPT_KEY}"));
  assert.equal(r.st, "ok");
  assert.equal(r.required, "");
  assert.equal(r.viol, "greenpt\tnoncanonical_name\tMY_GREENPT_KEY");
});

test("a provider keyed with GH_TOKEN is refused (the AFK slice's token, never a provider key)", () => {
  const r = parse(greenpt("${GH_TOKEN}"));
  assert.equal(r.viol, "greenpt\tgh_token_key\tGH_TOKEN");
  assert.equal(r.required, "");
});

test("a literal key is a not_ref violation — never a bucket entry", () => {
  const r = parse(greenpt("sk-literal-123"));
  assert.equal(r.viol, "greenpt\tnot_ref");
  assert.equal(r.required, "");
});

test("an empty apiKey is empty_credential (pi rejects the whole file)", () => {
  const r = parse(greenpt(""));
  assert.equal(r.viol, "greenpt\tempty_credential");
});

test("a !command credential is command_credential", () => {
  const r = parse(greenpt("!op read 'GreenPT'"));
  assert.equal(r.viol, "greenpt\tcommand_credential");
});

test("pi's ollama dummy is blessed_literal", () => {
  const r = parse(greenpt("ollama"));
  assert.equal(r.viol, "greenpt\tblessed_literal\tollama");
});

test("an absent apiKey is soft: PK_NO_CREDENTIAL, no violation (#91)", () => {
  const r = parse({ providers: { greenpt: { baseUrl: "https://example.invalid", models: [] } } });
  assert.equal(r.st, "ok");
  assert.equal(r.viol, "");
  assert.equal(r.nocred, "greenpt");
  assert.equal(r.required, "");
  assert.equal(r.keyless, "");
});

test("the keyless sentinel goes to PK_KEYLESS and contributes nothing (#91)", () => {
  const r = parse({ providers: { splash: { baseUrl: "http://127.0.0.1:8001/v1", apiKey: "no key required" } } });
  assert.equal(r.st, "ok");
  assert.equal(r.viol, "");
  assert.equal(r.keyless, "splash");
  assert.equal(r.required, "");
});

test("two providers deriving the same name collide: duplicate_name (#91 injectivity)", () => {
  const r = parse({
    providers: {
      one: { apiKey: "${ONE_API_KEY}" },
      One: { apiKey: "${ONE_API_KEY}" },
    },
  });
  assert.equal(r.required, "ONE_API_KEY");
  assert.equal(r.viol, "One\tduplicate_name\tONE_API_KEY\tone");
});

test("#116: the duplicate_name record's owner is the FIRST provider, separator-blind", () => {
  const r = parse({
    providers: {
      "green-pt": { apiKey: "${GREENPT_API_KEY}" },
      GreenPT: { apiKey: "${GREENPT_API_KEY}" },
    },
  });
  assert.equal(r.viol, "GreenPT\tduplicate_name\tGREENPT_API_KEY\tgreen-pt");
});

test("a selected provider the file does not define is absent_provider", () => {
  const r = parse(greenpt("${GREENPT_API_KEY}"), ["nope"]);
  assert.equal(r.viol, "nope\tabsent_provider");
  assert.equal(r.required, "");
});

test("no selection parses EVERY provider — copy-all, file order (#91)", () => {
  const r = parse({
    providers: {
      greenpt: { apiKey: "${GREENPT_API_KEY}" },
      splash: { apiKey: "no key required" },
      tensorx: { apiKey: "${TENSORX_API_KEY}" },
      nokey: { baseUrl: "https://x.example" },
    },
  });
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY|TENSORX_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY TENSORX_API_KEY");
  assert.equal(r.keyless, "splash");
  assert.equal(r.nocred, "nokey");
  assert.equal(r.viol, "");
});

test("selection subset: only selected providers contribute", () => {
  const r = parse(
    {
      providers: {
        a: { apiKey: "${A_API_KEY}" },
        b: { apiKey: "${B_API_KEY}" },
      },
    },
    ["b"],
  );
  assert.equal(r.required, "B_API_KEY");
  assert.equal(r.list, "B_API_KEY");
  assert.equal(r.viol, "");
});

test("invalid JSON: status 3, buckets reset, note on stderr", () => {
  const r = parse("not json", ["greenpt"]);
  assert.equal(r.st, "3");
  assert.equal(r.required, "");
  assert.equal(r.viol, "");
  assert.match(r.stderr, /cannot parse/);
});

test("a missing file: status 3", () => {
  const r = parse(null, ["greenpt"]);
  assert.equal(r.st, "3");
});

test("no providers object: status 3", () => {
  const r = parse({ models: [] }, ["greenpt"]);
  assert.equal(r.st, "3");
  assert.match(r.stderr, /no providers object/);
});

test("the owner classifies through envcheck.sh and never re-implements the ref shape", () => {
  const src = readFileSync(OWNER, "utf8");
  assert.match(src, /source "\$PROVIDERKEYS_DIR\/envcheck\.sh"/, "must reuse envcheck.sh");
  assert.match(readFileSync(resolve(ROOT, "bin", "lib", "providerkeyslib", "pkparse.sh"), "utf8"), /env_var_ref_name/, "classification must go through env_var_ref_name");
  assert.ok(!src.includes("^\\$\\{?"), "the ref regex must live only in envcheck.sh");
  assert.match(readFileSync(ENVCHECK, "utf8"), /^ENV_KEYLESS_SENTINEL="no key required"$/m, "the sentinel constant lives in the module (#126)");
  assert.match(src, /^PK_KEYLESS_SENTINEL="\$ENV_KEYLESS_SENTINEL"$/m, "the owner sources it under its PK_ alias (#126)");
  assert.ok(!/^PK_KEYLESS_SENTINEL="no key required"/m.test(src), "the owner must not re-assign the literal");
});
