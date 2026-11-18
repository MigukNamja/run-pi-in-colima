import { mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = process.cwd();
const valid = { providers: {
  alpha: { baseUrl: "http://localhost:1234/v1", apiKey: "${ALPHA_API_KEY}", apiKeyEnv: "ALPHA_KEY", models: [{ id: "a1" }, { id: "a2" }, { nope: 1 }] },
  beta: { baseUrl: "http://169.254.1.1/x", apiKey: "no key required", models: [{ id: "b1" }] },
  gamma: { apiKey: "" , apiKeyEnv: "bad-name" },
  delta: { apiKey: "!cmd" },
  eps: { apiKey: 5, models: "x" },
  zeta: { models: [{ id: "z1" }] },
  eta: "scalar",
  theta: [1],
  iota: { apiKey: "literal-secret", baseUrl: "https://127.0.0.1:99/p" },
} };
export const fixtures = {
  valid: JSON.stringify(valid),
  malformed: "{not json",
  noProviders: JSON.stringify({ other: 1 }),
  providersArray: JSON.stringify({ providers: [1, 2] }),
  missingCredential: JSON.stringify({ providers: { solo: { baseUrl: "http://x/v1", models: [{ id: "m" }] } } }),
  nullDoc: "null",
};
export const consumers = {
  agreement: 'env_assert_key_agreement "$F" ALPHA_API_KEY',
  agreementWire: 'w="$(env_agreement_wire "$F")" && cat "$w" | tr "\\0" "|"; echo',
  proxygate: 'env_models_env_ref_names "$F"',
  store: 'env_store_provider_key_names "$F"',
  parsewire: 'pk_parse_wire "$F" "" "$D/m"; echo "rc=$?"; cat "$D/m" 2>/dev/null | tr "\\0" "|"',
  parsewireSel: 'pk_parse_wire "$F" "alpha nosuch zeta constructor" "$D/m" | tr "\\0" "|"; echo "rc=${PIPESTATUS[0]}"; cat "$D/m" | tr "\\0" "|"',
  modelindex: 'pk_model_index "$F"; echo "rc=$?"; printf "%s|%s" "$PK_MODEL_PROVIDERS" "$PK_MODEL_IDS"',
  stale: 'pk_provider_names "$F"',
  translate: 'pk_translate "$F" "$D/out"; echo "rc=$?"; cat "$D/out" 2>/dev/null; printf "%s|%s" "$PK_TRANSLATED" "$PK_LINKLOCAL"',
};
export function runMatrix() {
  const d = mkdtempSync(join(tmpdir(), "pdmx-"));
  const out = {};
  for (const [cn, body] of Object.entries(consumers)) for (const [fn, text] of Object.entries(fixtures)) {
    const F = join(d, fn + ".json"); writeFileSync(F, text);
    const script = `source "$ROOT/bin/lib/providerkeys.sh"; ${body}`;
    const r = spawnSync("bash", ["-c", script], { env: { ...process.env, ROOT: root, F, D: d, HOME: d, XDG_CONFIG_HOME: d }, encoding: "utf8" });
    const norm = (t) => t.replaceAll(d, "<D>").replaceAll(root, "<R>").replace(/line \d+:/g, "line N:");
    out[cn + "/" + fn] = { stdout: norm(r.stdout), stderr: norm(r.stderr), status: r.status };
  }
  return out;
}

