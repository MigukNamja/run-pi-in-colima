import { test } from "node:test";
import assert from "node:assert/strict";
import { mref, parse } from "./providerkeys-helpers.mjs";

const MREF_SET = {
  providers: {
    greenpt: {
      baseUrl: "https://example.invalid",
      apiKey: "${GREENPT_API_KEY}",
      models: [{ id: "glm-5.3-flash" }, { id: "deepseek-v4.1-flash" }],
    },
    tensorx: {
      baseUrl: "https://example.invalid",
      apiKey: "${TENSORX_API_KEY}",
      models: [{ id: "deepseek/deepseek-v4.1-flash-1017" }, { id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M" }, { id: "agent@v2" }],
    },
  },
};

test("a qualified in-set reference resolves to itself, unchanged", () => {
  const r = mref(MREF_SET, "greenpt/glm-5.3-flash");
  assert.equal(r.st, "ok");
  assert.equal(r.ref, "greenpt/glm-5.3-flash");
});

test("a bare id resolves when exactly one copied provider declares it", () => {
  const r = mref(MREF_SET, "glm-5.3-flash");
  assert.equal(r.st, "ok");
  assert.equal(r.ref, "greenpt/glm-5.3-flash");
  const amb = mref({
    providers: {
      a: { apiKey: "${A_API_KEY}", models: [{ id: "dup" }] },
      b: { apiKey: "${B_API_KEY}", models: [{ id: "dup" }] },
    },
  }, "dup");
  assert.equal(amb.st, "1");
  assert.match(amb.err, /more than one copied provider \(a b\) — qualify the reference as provider\/id/);
});

test("an out-of-set reference is refused, naming the copied providers and ids", () => {
  const r = mref(MREF_SET, "glm-9-unicorn");
  assert.equal(r.st, "1");
  assert.equal(r.ref, "");
  assert.match(r.err, /'glm-9-unicorn' is not a copied model id — copied providers and ids: greenpt: glm-5\.3-flash, deepseek-v4\.1-flash; tensorx: /);
  const q = mref(MREF_SET, "greenpt/nope");
  assert.equal(q.st, "1");
  assert.match(q.err, /provider 'greenpt' has no copied model id 'nope' — copied ids for 'greenpt': glm-5\.3-flash, deepseek-v4\.1-flash/);
});

test("the default name is validated, not trusted: a set lacking it must pass --model", () => {
  const r = mref({ providers: { only: { apiKey: "${ONLY_API_KEY}", models: [{ id: "other-id" }] } } }, "glm-5.3-flash");
  assert.equal(r.st, "1");
  assert.match(r.err, /'glm-5\.3-flash' is not a copied model id/);
});

test("a level-shaped tail is refused with the --thinking remedy (the stem exists)", () => {
  const q = mref(MREF_SET, "greenpt/glm-5.3-flash:high");
  assert.equal(q.st, "1");
  assert.match(q.err, /ends in ':high' — a thinking level never comes from the model id; pass --thinking high \(the copied id 'glm-5\.3-flash' exists under provider 'greenpt'\)/);
  const b = mref(MREF_SET, "glm-5.3-flash:xhigh");
  assert.equal(b.st, "1");
  assert.match(b.err, /ends in ':xhigh' — a thinking level never comes from the model id/);
  const amb = mref({
    providers: {
      a: { apiKey: "${A_API_KEY}", models: [{ id: "m" }] },
      b: { apiKey: "${B_API_KEY}", models: [{ id: "m" }] },
    },
  }, "m:low");
  assert.equal(amb.st, "1");
  assert.match(amb.err, /pass --thinking low and qualify the id as provider\/id/);
});

test("':' and '@' survive end-to-end; a slash-bearing id splits only where a real provider name matches", () => {
  for (const [model, ref] of [
    ["tensorx/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", "tensorx/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M"],
    ["tensorx/agent@v2", "tensorx/agent@v2"],
    ["deepseek/deepseek-v4.1-flash-1017", "tensorx/deepseek/deepseek-v4.1-flash-1017"],
  ]) {
    const r = mref(MREF_SET, model);
    assert.equal(r.st, "ok", `${model}: ${r.err}`);
    assert.equal(r.ref, ref, `${model} -> ${r.ref}`);
  }
});

test("references outside the character set are refused; so is a slash-bearing provider name", () => {
  const bad = mref(MREF_SET, "bad ref");
  assert.equal(bad.st, "1");
  assert.match(bad.err, /is not in the model-reference character set/);
  const slash = mref({ providers: { "a/b": { apiKey: "${AB_API_KEY}", models: [{ id: "m1" }] } } }, "a/b/m1");
  assert.equal(slash.st, "1");
  assert.match(slash.err, /provider name 'a\/b' contains '\/' or is outside the provider-name character set/);
  const pv = parse({ providers: { "a/b": { apiKey: "${AB_API_KEY}" } } });
  assert.match(pv.viol, /a\/b\tprovider_name\ta\/b/);
  const mv = parse({ providers: { ok: { apiKey: "${OK_API_KEY}", models: [{ id: "bad id with space" }] } } });
  assert.match(mv.viol, /ok\tmodel_id\tbad id with space/);
});

test("pk_model_ref: missing file or empty model is refused with a data/naming error", () => {
  const nofile = mref(null, "x");
  assert.equal(nofile.st, "3");
  const empty = mref(MREF_SET, "");
  assert.equal(empty.st, "1");
  assert.match(empty.err, /the model reference is empty/);
});

test("pk_model_ref: unparseable JSON and a providers-less document are data errors (status 3)", () => {
  const bad = mref("this is { not json", "x");
  assert.equal(bad.st, "3");
  assert.equal(bad.ref, "");
  assert.match(bad.stderr, /pk_model_index: cannot parse .* as JSON/);
  const noprov = mref({ models: [] }, "x");
  assert.equal(noprov.st, "3");
  assert.match(noprov.stderr, /pk_model_index: no providers object in/);
});

test("a qualified :level tail whose stem does not exist falls to the no-such-id refusal, naming the full tailed id", () => {
  const r = mref(MREF_SET, "greenpt/nope:high");
  assert.equal(r.st, "1");
  assert.equal(r.ref, "");
  assert.match(r.err, /provider 'greenpt' has no copied model id 'nope:high' — copied ids for 'greenpt': glm-5\.3-flash, deepseek-v4\.1-flash/);
});
